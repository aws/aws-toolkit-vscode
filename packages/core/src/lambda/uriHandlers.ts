/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode'
import * as nls from 'vscode-nls'

import { SearchParams } from '../shared/vscode/uriHandler'
import { openLambdaFolderForEdit } from './commands/editLambda'
import { showConfirmationMessage } from '../shared/utilities/messages'
import globals from '../shared/extensionGlobals'
import { telemetry } from '../shared/telemetry/telemetry'
import { ToolkitError, isUserCancelledError } from '../shared/errors'
import { getLogger } from '../shared/logger/logger'
import { isValidAwsRegionName } from '../shared/utilities/regionValidation'

const localize = nls.loadMessageBundle()

export function handleLambdaUriError(e: unknown, functionName: string, region: string): void {
    // Classify cancellations for telemetry metrics
    const message = e instanceof Error ? e.message : ''
    const isCancellation =
        isUserCancelledError(e) ||
        message.toLowerCase().includes('canceled') ||
        message.toLowerCase().includes('cancelled')

    if (isCancellation) {
        getLogger().info(`Opening Lambda function cancelled: ${message}`)
        throw ToolkitError.chain(e, 'User cancelled operation', { cancelled: true })
    }

    // Handle other errors
    void vscode.window.showErrorMessage(`Unable to open function ${functionName} in region ${region}: ${e}`)
    throw ToolkitError.chain(e, 'Failed to open Lambda function')
}

export function registerLambdaUriHandler() {
    async function openFunctionHandler(params: ReturnType<typeof parseOpenParams>) {
        await telemetry.lambda_uriHandler.run(async () => {
            try {
                if (params.isCfn === 'true') {
                    const response = await showConfirmationMessage({
                        prompt: localize(
                            'AWS.lambda.open.confirmInStack',
                            'The function you are attempting to open is in a CloudFormation stack. Editing the function code could lead to stack drift.'
                        ),
                        confirm: localize('AWS.lambda.open.confirmStack', 'Confirm'),
                        cancel: localize('AWS.lambda.open.cancelStack', 'Cancel'),
                    })
                    if (!response) {
                        return
                    }
                }
                // Only the plain name is sent to Lambda, so the function always comes from the account the user is
                // signed in to (possibly via the console login offered inside openLambdaFolderForEdit). For an ARN,
                // the account is checked against the function Lambda returns, once credentials are established.
                await openLambdaFolderForEdit(params.functionName, params.region, params.accountId)
            } catch (e) {
                handleLambdaUriError(e, params.functionName, params.region)
            }
        })
    }

    return vscode.Disposable.from(
        globals.uriHandler.onPath('/lambda/load-function', openFunctionHandler, parseOpenParams)
    )
}

// Sample urls:
// vscode://AmazonWebServices.aws-toolkit-vscode/lambda/load-function?functionName=fnf-func-1&region=us-east-1&isCfn=true
// vscode://AmazonWebServices.aws-toolkit-vscode/lambda/load-function?functionName=arn:aws:lambda:us-east-1:123456789012:function:fnf-func-1&region=us-east-1
export function parseOpenParams(query: SearchParams) {
    const rawName = query.getOrThrow(
        'functionName',
        localize('AWS.lambda.open.missingName', 'A function name must be provided')
    )
    const region = query.getOrThrow('region', localize('AWS.lambda.open.missingRegion', 'A region must be provided'))
    const isCfn = query.get('isCfn')

    if (!isValidAwsRegionName(region)) {
        throw new Error(localize('AWS.lambda.open.invalidRegion', 'Invalid region'))
    }

    // The name becomes part of a local path that is written to and opened as a workspace, so only a plain function
    // name or an unqualified function ARN is accepted. For an ARN only the plain name is used from here on, and the
    // account is checked against the function Lambda returns (see openLambdaFolderForEdit).
    if (functionNamePattern.test(rawName)) {
        return { functionName: rawName, region, isCfn }
    }
    const arn = functionArnPattern.exec(rawName)
    if (arn?.groups && arn.groups.region === region) {
        return { functionName: arn.groups.name, region, isCfn, accountId: arn.groups.accountId }
    }
    throw new Error(localize('AWS.lambda.open.invalidName', 'Invalid function name'))
}

/** Lambda function names: letters, numbers, hyphens and underscores, up to 64 characters. */
const functionNamePattern = /^[A-Za-z0-9_-]{1,64}$/

/** Unqualified Lambda function ARN, e.g. `arn:aws:lambda:us-east-1:123456789012:function:my-function`. */
const functionArnPattern =
    /^arn:aws(-[a-z]+)*:lambda:(?<region>[a-z0-9-]+):(?<accountId>\d{12}):function:(?<name>[A-Za-z0-9_-]{1,64})$/
