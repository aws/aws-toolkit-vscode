/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as vscode from 'vscode'
import { SearchParams, UriHandler } from '../shared/vscode/uriHandler'
import { getCodeCatalystConfig } from '../shared/clients/codecatalystClient'
import { CodeCatalystCommands } from './commands'
import { defaultSsoRegion } from '../auth/connection'
import { getLogger } from '../shared/logger/logger'
import { builderIdStartUrl } from '../auth/sso/constants'
import { isValidAwsRegionName } from '../shared/utilities/regionValidation'

type ConnectParams = {
    devEnvironmentId: string
    spaceName: string
    projectName: string
    sso?: {
        startUrl: string
        region: string
    }
}

export function register(
    handler: UriHandler,
    commands: Pick<typeof CodeCatalystCommands.declared, 'cloneRepo' | 'openDevEnv'>
) {
    async function cloneHandler(params: ReturnType<typeof parseCloneParams>) {
        if (params.url.authority.endsWith(getCodeCatalystConfig().gitHostname)) {
            await commands.cloneRepo.execute(undefined, params.url)
        } else {
            await vscode.commands.executeCommand('git.clone', params.url.toString())
        }
    }

    async function connectHandler(params: ConnectParams) {
        await commands.openDevEnv.execute(
            undefined,
            {
                id: params.devEnvironmentId,
                org: { name: params.spaceName },
                project: { name: params.projectName },
            },
            undefined,
            params.sso
        )
    }

    return vscode.Disposable.from(
        handler.onPath('/clone', cloneHandler, parseCloneParams),
        handler.onPath('/connect/codecatalyst', connectHandler, parseConnectParams),
        handler.onPath('/connect/caws', connectHandler, parseConnectParamsOld) // FIXME: remove this before GA
    )
}

function parseCloneParams(query: SearchParams) {
    return { url: query.getAsOrThrow('url', 'A URL must be provided', (v) => vscode.Uri.parse(v, true)) }
}

/** Dev Environment ids are UUIDs. The id becomes the SSH hostname, which is expanded into the ProxyCommand. */
const devEnvironmentIdPattern = /^[A-Za-z0-9-]{1,64}$/

function validateDevEnvironmentId(id: string): void {
    if (!devEnvironmentIdPattern.test(id)) {
        throw new Error('Invalid "devEnvironmentId" parameter')
    }
}

/**
 * The SSO region is used to build the sign-in endpoint (`oidc.<region>.amazonaws.com`) and the browser login URL,
 * so an unchecked value could redirect sign-in to an arbitrary host.
 */
function validateSsoParams(startUrl: string, region: string): void {
    if (!isValidAwsRegionName(region)) {
        throw new Error('Invalid "sso_region" parameter')
    }
    let url: URL | undefined
    try {
        url = new URL(startUrl)
    } catch {
        url = undefined
    }
    if (url?.protocol !== 'https:' || url.username !== '' || url.password !== '') {
        throw new Error('Invalid "sso_start_url" parameter')
    }
}

export function parseConnectParams(query: SearchParams): ConnectParams {
    const params = query.getFromKeysOrThrow('devEnvironmentId', 'spaceName', 'projectName')
    validateDevEnvironmentId(params.devEnvironmentId)

    const startUrl = query.get('sso_start_url')
    const region = query.get('sso_region')
    if (startUrl === null || region === null) {
        getLogger().debug(`No IdC SSO params provided in CodeCatalyst URI, defaulting to Builder ID.`)
        return { ...params, sso: { startUrl: builderIdStartUrl, region: defaultSsoRegion } }
    }

    validateSsoParams(startUrl, region)
    return { ...params, sso: { startUrl, region } }
}

function parseConnectParamsOld(query: SearchParams): ConnectParams {
    const params = query.getFromKeysOrThrow('devEnvironmentId', 'organizationName', 'projectName')
    validateDevEnvironmentId(params.devEnvironmentId)
    return {
        devEnvironmentId: params.devEnvironmentId,
        spaceName: params.organizationName,
        projectName: params.projectName,
    }
}
