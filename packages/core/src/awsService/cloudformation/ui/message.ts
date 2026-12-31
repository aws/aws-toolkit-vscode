/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { window, commands } from 'vscode'
import { LanguageClient } from 'vscode-languageclient/node'
import { getDeploymentStatus } from '../stacks/actions/stackActionApi'
import { StackActionPhase, StackActionState, HookFailure } from '../stacks/actions/stackActionRequestType'
import { commandKey } from '../utils'

export async function showDeploymentCompletion(
    client: LanguageClient,
    deploymentId: string,
    stackName: string
): Promise<void> {
    try {
        const pollResult = await getDeploymentStatus(client, { id: deploymentId })

        if (
            pollResult.phase === StackActionPhase.DEPLOYMENT_COMPLETE &&
            pollResult.state === StackActionState.SUCCESSFUL
        ) {
            void window.showInformationMessage(`Deployment completed successfully for stack '${stackName}'`)
        } else if (
            pollResult.phase === StackActionPhase.DEPLOYMENT_FAILED ||
            pollResult.phase === StackActionPhase.VALIDATION_FAILED ||
            pollResult.state === StackActionState.FAILED
        ) {
            void window.showErrorMessage(`Deployment failed for stack '${stackName}'`)
        } else {
            void window.showWarningMessage(`Deployment status unknown for stack '${stackName}'`)
        }
    } catch (error) {
        void window.showErrorMessage(`Error checking deployment status for stack '${stackName}'`)
    }
}

export function showDeploymentSuccess(stackName: string, hookFailures?: HookFailure[]) {
    const warnings = hookFailures?.filter((h) => h.failureMode === 'WARN') ?? []
    if (warnings.length === 0) {
        void window.showInformationMessage(`Deployment completed successfully for stack '${stackName}'`)
        return
    }
    const names = [...new Set(warnings.map((h) => h.typeName).filter(Boolean))].join(', ')
    void window
        .showWarningMessage(
            `Deployment completed for stack '${stackName}' with warnings from hook(s): ${names}.`,
            'View Stack Events'
        )
        .then((selection) => {
            if (selection === 'View Stack Events') {
                void commands.executeCommand(commandKey('stack.events.focus'))
            }
        })
}

export function showChangeSetDeletionSuccess(changeSetName: string, stackName: string) {
    void window.showInformationMessage(
        `Deletion completed successfully for change set: ${changeSetName}, in stack '${stackName}'`
    )
}

export function showDeploymentFailure(stackName: string, failureReason: string, hookFailures?: HookFailure[]) {
    showHookAwareFailure('Deployment', stackName, failureReason, hookFailures)
}

function showHookAwareFailure(
    operation: string,
    stackName: string,
    failureReason: string,
    hookFailures?: HookFailure[]
) {
    const blocking = hookFailures?.filter((h) => h.failureMode !== 'WARN') ?? []
    if (blocking.length > 0) {
        const names = [...new Set(blocking.map((h) => h.typeName).filter(Boolean))].join(', ')
        const reasonSuffix = failureReason && failureReason !== 'UNKNOWN' ? ` ${failureReason}` : ''
        void window
            .showErrorMessage(
                `${operation} of stack '${stackName}' was blocked by hook(s): ${names}.${reasonSuffix}`,
                'View Hooks'
            )
            .then((selection) => {
                if (selection === 'View Hooks') {
                    void commands.executeCommand('aws.cloudformation.focus')
                }
            })
        return
    }
    void window.showErrorMessage(`${operation} failed for stack '${stackName}' with reason: ${failureReason}`)
}

export function showChangeSetDeletionFailure(changeSetName: string, stackName: string, failureReason: string) {
    void window.showErrorMessage(
        `Change Set Deletion failed for change set: ${changeSetName}, in stack '${stackName}' with reason: ${failureReason}`
    )
}

export function showValidationStarted(stackName: string) {
    void window.showInformationMessage(`Validation started for stack '${stackName}'`)
}

export function showValidationSuccess(stackName: string) {
    void window.showInformationMessage(`Validation completed successfully for stack '${stackName}'`)
}

export function showValidationFailure(stackName: string, failureReason: string, hookFailures?: HookFailure[]) {
    showHookAwareFailure('Validation', stackName, failureReason, hookFailures)
}

export function showDeploymentStarted(stackName: string) {
    void window.showInformationMessage(`Deployment started for stack '${stackName}'`)
}

export function showChangeSetDeletionStarted(changeSetName: string, stackName: string) {
    void window.showInformationMessage(`Deletion started for change set: ${changeSetName}, in stack '${stackName}'`)
}

export function showErrorMessage(message: string) {
    void window.showErrorMessage(message)
}

export async function showWarningConfirmation(warningCount: number): Promise<boolean> {
    const proceed = await window.showWarningMessage(
        `There are ${warningCount} warning(s). Do you want to proceed with deployment?`,
        'Proceed',
        'Cancel'
    )
    return proceed === 'Proceed'
}
