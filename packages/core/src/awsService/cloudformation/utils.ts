/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { ExtensionConfigKey, ExtensionId } from './extensionConfig'
import { Position, env } from 'vscode'
import { isAnonymousClientId } from '../../shared/telemetry/util'
import * as path from 'path'
import * as semver from 'semver'
import { fs } from '../../shared/fs/fs'
import { ToolkitError } from '../../shared/errors'
import { getLogger } from '../../shared/logger/logger'

export function toString(value: unknown): string {
    if (value === undefined || !['object', 'function'].includes(typeof value)) {
        return String(value)
    }

    return JSON.stringify(value)
}

export function formatMessage(message: string): string {
    return `${ExtensionId}: ${message}`
}

/**
 * A placeholder id is never forwarded so the server can assign its own; `getClientId` is memoized,
 * so the telemetry preference is checked here as well.
 */
export function clientIdForInitialization(telemetryEnabled: boolean, clientId: string): string | undefined {
    return telemetryEnabled && !isAnonymousClientId(clientId) ? clientId : undefined
}

/** Startup errors that identify a cause the user can act on, by error code. */
const actionableStartupMessages: Record<string, string> = {
    ManifestFetchFailed: 'Failed to fetch CloudFormation LSP manifest. Check your network connection.',
    NoCompatibleVersion: 'No compatible CloudFormation LSP version found for your platform.',
    RemoteDownloadFailed: 'Failed to download CloudFormation LSP. Check your network connection.',
    ExtractionFailed: 'Failed to extract CloudFormation LSP.',
    HashIntegrityFailed: 'Downloaded file integrity check failed. The file may be corrupted.',
}

/** Emitted by `LspLauncher` when the server process could not be started even after a reinstall. */
const startFailedCode = 'LspStartFailed'
const startFailedMessage = 'CloudFormation language server failed to start. See the AWS Toolkit logs for details.'

/**
 * Maps a startup error to a user-facing message. Errors that identify a cause the user can act on (an unsupported
 * Node.js, or an install error) take precedence over the generic process-start failure anywhere in the `cause` chain.
 */
export function startupFailureMessage(error: unknown): string | undefined {
    const codes = collectErrorCodes(error)
    if (codes.includes(unsupportedNodeCode)) {
        return unsupportedRuntimeMessage()
    }
    const actionableCode = codes.find((code) => code in actionableStartupMessages)
    if (actionableCode) {
        return formatMessage(actionableStartupMessages[actionableCode])
    }
    if (codes.includes(startFailedCode)) {
        return formatMessage(startFailedMessage)
    }
    return undefined
}

/** Message for an editor whose Node.js is older than the CloudFormation language server needs. */
export function unsupportedRuntimeMessage(): string {
    return formatMessage(
        `CloudFormation language features require a newer version of ${env.appName}. Update ${env.appName} to use them.`
    )
}

/** Whether reinstalling the server could fix `error`. A Node.js runtime mismatch can't be fixed that way. */
export function canRepairStartFailure(error: unknown): boolean {
    return !(error instanceof ToolkitError && error.code === unsupportedNodeCode)
}

function collectErrorCodes(error: unknown): string[] {
    const codes: string[] = []
    let current = error
    while (current instanceof Error) {
        const code = (current as Error & { code?: unknown }).code
        if (typeof code === 'string') {
            codes.push(code)
        }
        current = (current as Error & { cause?: unknown }).cause
    }
    return codes
}

export function commandKey(key: string): string {
    return `${ExtensionConfigKey}.${key}`
}

export const cloudFormationUiClickMetric = 'cloudformation_nodeExpansion'

export function getStackStatusClass(status?: string): string {
    if (!status) {
        return ''
    }
    // Terminal success states
    if (status.includes('COMPLETE') && !status.includes('ROLLBACK')) {
        return 'status-complete'
    }
    // Terminal failed states
    if (status.includes('FAILED') || status.includes('ROLLBACK')) {
        return 'status-failed'
    }
    // Transient states (in progress)
    if (status.includes('PROGRESS')) {
        return 'status-progress'
    }
    return ''
}

export function isStackInTransientState(status: string): boolean {
    return status.includes('_IN_PROGRESS') || status.includes('_CLEANUP_IN_PROGRESS')
}

export function extractErrorMessage(error: unknown) {
    if (error instanceof Error) {
        const prefix = error.name === 'Error' ? '' : `${error.name}: `
        return `${prefix}${error.message}`
    }

    return toString(error)
}

/**
 * Finds the position of the parameter description value where the cursor should be placed.
 * Returns the position between the quotes of the Description property.
 */
export function findParameterDescriptionPosition(
    text: string,
    parameterName: string,
    documentType: string
): Position | undefined {
    const lines = text.split('\n')

    if (documentType === 'JSON') {
        return findJsonParameterDescriptionPosition(lines, parameterName)
    } else {
        return findYamlParameterDescriptionPosition(lines, parameterName)
    }
}

/**
 * Finds the description position in JSON format.
 * Looks for: "ParameterName": { ... "Description": "HERE" ... }
 */
function findParameterDescription(
    lines: string[],
    parameterPattern: RegExp,
    descriptionMatcher: (line: string) => { match: RegExpMatchArray; character: number } | undefined,
    endMatcher: (line: string) => boolean
): Position | undefined {
    let inParameter = false

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]

        if (!inParameter && parameterPattern.test(line)) {
            inParameter = true
            continue
        }

        if (inParameter) {
            const result = descriptionMatcher(line)
            if (result) {
                return new Position(i, result.character)
            }

            if (endMatcher(line)) {
                break
            }
        }
    }

    return undefined
}

function findJsonParameterDescriptionPosition(lines: string[], parameterName: string): Position | undefined {
    const parameterPattern = new RegExp(`^\\s*"${escapeRegex(parameterName)}"\\s*:\\s*\\{`)

    return findParameterDescription(
        lines,
        parameterPattern,
        (line) => {
            const match = line.match(/^(\s*)"Description"\s*:\s*"([^"]*)"/)
            return match
                ? { match, character: match[1].length + '"Description": "'.length + match[2].length }
                : undefined
        },
        (line) => !!line.match(/^\s*\}/)
    )
}

/**
 * Finds the description position in YAML format.
 * Looks for: ParameterName: ... Description: "HERE" ...
 */
function findYamlParameterDescriptionPosition(lines: string[], parameterName: string): Position | undefined {
    const parameterPattern = new RegExp(`^\\s*${escapeRegex(parameterName)}\\s*:`)

    return findParameterDescription(
        lines,
        parameterPattern,
        (line) => {
            const match = line.match(/^(\s*)Description\s*:\s*(['"]?)([^'"]*)\2/)
            return match
                ? { match, character: match[1].length + 'Description: '.length + match[2].length + match[3].length }
                : undefined
        },
        (line) => !!line.match(/^\s*\w+\s*:/) && !line.match(/^\s*(Type|Default|Description|AllowedValues)\s*:/)
    )
}

/**
 * Escapes special regex characters in a string.
 */
function escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Error code for a server whose declared `engines.node` needs a newer Node.js than the extension host runs. */
export const unsupportedNodeCode = 'CfnLspUnsupportedNode'

/** `name` in the CloudFormation language server's `package.json`. */
const serverPackageName = '@aws/cloudformation-languageserver'

/**
 * Throws if the server at `serverPath` needs a newer Node.js than `nodeVersion`, per the `engines.node` range in
 * the server's `package.json`. The server runs on the extension host's Node.js (`process.execPath`), so such a
 * server crashes while loading.
 *
 * Doesn't throw, so the server is started, when the requirement can't be determined: no readable
 * `package.json` next to the server (dev or custom builds), a `package.json` of another package, no `engines.node`,
 * or a range semver can't parse. Also doesn't throw when `nodeVersion` is outside the range because it is newer.
 */
export async function assertServerSupportsRuntime(
    serverPath: string,
    nodeVersion: string = process.versions.node
): Promise<void> {
    const logger = getLogger('awsCfnLsp')
    const packageJsonPath = path.join(path.dirname(serverPath), 'package.json')
    let packageJson: any
    try {
        packageJson = JSON.parse(await fs.readFileText(packageJsonPath))
    } catch (err) {
        logger.debug(`Not checking the Node.js version: cannot read ${packageJsonPath}: ${err}`)
        return
    }
    if (packageJson?.name !== serverPackageName) {
        logger.debug(`Not checking the Node.js version: ${packageJsonPath} is not ${serverPackageName}`)
        return
    }
    const required = packageJson.engines?.node
    if (typeof required !== 'string' || semver.validRange(required) === null) {
        logger.debug('Not checking the Node.js version: unusable engines.node %O', required)
        return
    }
    const options = { includePrerelease: true }
    if (semver.satisfies(nodeVersion, required, options)) {
        return
    }
    if (!semver.ltr(nodeVersion, required, options)) {
        logger.warn(`Node.js ${nodeVersion} is newer than the language server declares (${required}); starting it`)
        return
    }
    throw new ToolkitError(
        `CloudFormation language server requires Node.js ${required}, but this editor runs Node.js ${nodeVersion}`,
        { code: unsupportedNodeCode }
    )
}
