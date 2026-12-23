/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Validation for values that arrive from untrusted sources (deeplinks, the local callback server) and later reach
 * a shell: the SSH hostname is expanded into the ProxyCommand (run by `cmd.exe /c` on Windows), and reconnect URLs
 * are passed to `open()` (run by PowerShell `Start` on Windows). Every check here is an allowlist.
 *
 * This module must not import `vscode`: it is also used by the detached server.
 */

import { isSafeSshHostname } from '../../shared/sshHostname'

export { isSafeSshHostname }

/** SageMaker space ARN, e.g. `arn:aws:sagemaker:us-west-2:123456789012:space/d-abc123/my-space` */
const spaceArnPattern = /^arn:aws(-[a-z]+)*:sagemaker:[a-z0-9-]+:\d{12}:space\/d-[a-z0-9]+\/[A-Za-z0-9-]{1,63}$/

/** EKS cluster ARN, e.g. `arn:aws:eks:us-west-2:123456789012:cluster/my-cluster` */
const eksClusterArnPattern = /^arn:aws(-[a-z]+)*:eks:[a-z0-9-]+:\d{12}:cluster\/[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/

/** SageMaker domain id, e.g. `d-abc123` */
const domainIdPattern = /^d-[a-z0-9]{1,63}$/

/** DataZone (SageMaker Unified Studio) domain id, e.g. `dzd-abc123` or `dzd_abc123`. Same pattern as smusUtils. */
const dataZoneDomainIdPattern = /^dzd[-_][A-Za-z0-9_-]{1,36}$/

/** Generic identifier (user profile, HyperPod workspace/namespace names). */
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/

/** SSM session id (also allows the ARN form). */
const ssmSessionIdPattern = /^[A-Za-z0-9._@:+=/-]{1,256}$/

/** SSM session token: opaque, base64 / base64url / JWT-like. */
const ssmTokenPattern = /^[A-Za-z0-9+/=._~-]{1,16384}$/

/** App type, e.g. `JupyterLab`, `CodeEditor`. */
const appTypePattern = /^[A-Za-z]{1,64}$/

/** SSM data channel hosts, e.g. `ssmmessages.us-west-2.amazonaws.com` */
const ssmStreamHostPattern = /^ssmmessages(-fips)?\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/

/** SageMaker AI Studio hosts (prod and pre-prod). */
const studioHostPatterns = [
    /^[a-z0-9-]+(\.[a-z0-9-]+)*\.sagemaker\.aws$/,
    /^[a-z0-9-]+(\.[a-z0-9-]+)*\.asfiovnxocqpcry\.com$/,
]

/** SageMaker Unified Studio portal hosts, e.g. `dzd_abc.sagemaker.us-east-1.on.aws`, `d-abc.sagemaker-gamma.us-west-2.on.aws` */
const smusHostPattern = /^[a-z0-9_-]+\.sagemaker(-[a-z]+)?\.[a-z0-9-]+\.on\.aws$/

/** Loopback hosts, allowed over http for local console development. */
const loopbackHosts = ['localhost', '127.0.0.1']

/**
 * Characters allowed anywhere in a URL that we open or hand to the SSM plugin. Excludes characters that are special
 * to cmd.exe or PowerShell inside a double-quoted string (`"`, `` ` ``, `$`, `%` is allowed only as part of
 * percent-encoding, checked separately), whitespace, control characters, and non-ASCII.
 */
const safeUrlCharsPattern = /^[A-Za-z0-9\-._~:/?#[\]@!&'()*+,;=%]+$/
const badPercentEncodingPattern = /%(?![0-9A-Fa-f]{2})/

export class DeeplinkValidationError extends Error {
    public override readonly name = 'DeeplinkValidationError'
}

function fail(field: string): never {
    // Do not echo the rejected value: it may contain an injection payload or a secret.
    throw new DeeplinkValidationError(`Invalid "${field}" parameter`)
}

function hasSafeUrlChars(value: string): boolean {
    return safeUrlCharsPattern.test(value) && !badPercentEncodingPattern.test(value)
}

function tryParseUrl(value: string): URL | undefined {
    try {
        return new URL(value)
    } catch {
        return undefined
    }
}

function hasNoUserInfoOrPort(url: URL): boolean {
    return url.username === '' && url.password === '' && url.port === ''
}

export function isValidSpaceArn(value: string): boolean {
    return spaceArnPattern.test(value)
}

export function isValidEksClusterArn(value: string): boolean {
    return eksClusterArnPattern.test(value)
}

export function isValidDomainId(value: string): boolean {
    return domainIdPattern.test(value)
}

export function isValidDataZoneDomainId(value: string): boolean {
    return dataZoneDomainIdPattern.test(value)
}

export function isValidIdentifier(value: string): boolean {
    return identifierPattern.test(value)
}

export function isValidSsmSessionId(value: string): boolean {
    return ssmSessionIdPattern.test(value)
}

export function isValidSsmToken(value: string): boolean {
    return ssmTokenPattern.test(value)
}

export function isValidAppType(value: string): boolean {
    return appTypePattern.test(value)
}

/** True if `value` is a `wss://` URL to an SSM data channel endpoint. */
export function isValidSsmStreamUrl(value: string): boolean {
    if (!hasSafeUrlChars(value)) {
        return false
    }
    const url = tryParseUrl(value)
    return (
        url !== undefined &&
        url.protocol === 'wss:' &&
        hasNoUserInfoOrPort(url) &&
        url.hash === '' &&
        ssmStreamHostPattern.test(url.hostname)
    )
}

/**
 * True if `value` is safe to pass to `open()` as a session reconnect URL: https to a SageMaker AI / SageMaker Unified
 * Studio host (or http to loopback), no credentials, and no shell-special characters.
 *
 * @param allowQuery Whether a query string is allowed. Base URLs taken from a deeplink must not carry one; the final
 * URL built by the Toolkit does.
 */
export function isSafeReconnectUrl(value: string, opts: { allowQuery: boolean }): boolean {
    if (!hasSafeUrlChars(value)) {
        return false
    }
    const url = tryParseUrl(value)
    if (url === undefined || url.username !== '' || url.password !== '' || url.hash !== '') {
        return false
    }
    if (!opts.allowQuery && url.search !== '') {
        return false
    }
    if (url.protocol === 'http:') {
        return loopbackHosts.includes(url.hostname)
    }
    if (url.protocol !== 'https:' || url.port !== '') {
        return false
    }
    return studioHostPatterns.some((p) => p.test(url.hostname)) || smusHostPattern.test(url.hostname)
}

/** Throws unless `value` is safe to pass to `open()`. Call this immediately before every `open()` of a reconnect URL. */
export function assertSafeReconnectUrl(value: string): void {
    if (!isSafeReconnectUrl(value, { allowQuery: true })) {
        fail('reconnect url')
    }
}

/** Throws unless `value` is safe to use as the SSH hostname. */
export function assertSafeSshHostname(value: string): void {
    if (!isSafeSshHostname(value)) {
        throw new DeeplinkValidationError('Invalid SSH hostname')
    }
}

/* eslint-disable @typescript-eslint/naming-convention -- property names mirror the deeplink query parameters */
export interface SsmSessionParams {
    session: string
    ws_url: string
    token: string
}

/* eslint-enable @typescript-eslint/naming-convention */

/** Validates the SSM session values from a deeplink or the session refresh callback. */
export function validateSsmSessionParams(params: SsmSessionParams): void {
    if (!isValidSsmSessionId(params.session)) {
        fail('session')
    }
    if (!isValidSsmStreamUrl(params.ws_url)) {
        fail('ws_url')
    }
    if (!isValidSsmToken(params.token)) {
        fail('token')
    }
}

/* eslint-disable @typescript-eslint/naming-convention -- property names mirror the deeplink query parameters */
export interface SpaceConnectParams extends SsmSessionParams {
    connection_identifier: string
    domain: string
    user_profile: string
    'cell-number': string
    app_type?: string
}

/* eslint-enable @typescript-eslint/naming-convention */

/**
 * Validates the parameters of the `/connect/sagemaker` and `/connect/smus` deeplinks.
 *
 * @param opts.smus The SageMaker Unified Studio console sends the DataZone domain id (`dzd-...`) as `domain`. It is only
 * stored for SMUS (the refresh URL comes from `reconnect_base_url`), so either id format is accepted there. SageMaker AI
 * builds its refresh URL from `domain`, so only a SageMaker domain id (`d-...`) is accepted.
 */
export function validateSpaceConnectParams(
    params: SpaceConnectParams,
    opts?: { reconnectBaseUrl?: string; smus?: boolean }
): void {
    if (!isValidSpaceArn(params.connection_identifier)) {
        fail('connection_identifier')
    }
    if (!isValidDomainId(params.domain) && !(opts?.smus && isValidDataZoneDomainId(params.domain))) {
        fail('domain')
    }
    if (!isValidIdentifier(params.user_profile)) {
        fail('user_profile')
    }
    validateSsmSessionParams(params)
    if (params.app_type !== undefined && !isValidAppType(params.app_type)) {
        fail('app_type')
    }
    if (opts?.reconnectBaseUrl !== undefined && !isSafeReconnectUrl(opts.reconnectBaseUrl, { allowQuery: false })) {
        fail('reconnect_base_url')
    }
}

/* eslint-disable @typescript-eslint/naming-convention -- property names mirror the deeplink query parameters */
export interface HyperpodConnectParams {
    sessionId: string
    streamUrl: string
    sessionToken: string
    'cell-number': string
    workspaceName?: string
    namespace?: string
    eksClusterArn?: string
    refreshUrl?: string
}

/* eslint-enable @typescript-eslint/naming-convention */

/** Validates the parameters of the `/connect/workspace` (HyperPod) deeplink. */
export function validateHyperpodConnectParams(params: HyperpodConnectParams): void {
    if (!isValidSsmSessionId(params.sessionId)) {
        fail('sessionId')
    }
    if (!isValidSsmStreamUrl(params.streamUrl)) {
        fail('streamUrl')
    }
    if (!isValidSsmToken(params.sessionToken)) {
        fail('sessionToken')
    }
    if (params.workspaceName !== undefined && !isValidIdentifier(params.workspaceName)) {
        fail('workspaceName')
    }
    if (params.namespace !== undefined && !isValidIdentifier(params.namespace)) {
        fail('namespace')
    }
    if (params.eksClusterArn !== undefined && !isValidEksClusterArn(params.eksClusterArn)) {
        fail('eksClusterArn')
    }
    if (params.refreshUrl !== undefined && !isSafeReconnectUrl(params.refreshUrl, { allowQuery: false })) {
        fail('refreshUrl')
    }
}
