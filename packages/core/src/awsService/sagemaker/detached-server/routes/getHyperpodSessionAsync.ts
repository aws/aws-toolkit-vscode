/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

// Disabled: detached server files cannot import vscode.
/* eslint-disable aws-toolkits/no-console-log */
import { IncomingMessage, ServerResponse } from 'http'
import url from 'url'
import { getHyperpodFreshEntry, getHyperpodRequestStatus, readHyperpodMapping } from '../hyperpodMappingUtils'
import { open, readServerInfo } from '../utils'
import { assertSafeReconnectUrl, isSafeReconnectUrl } from '../../deeplinkValidation'

const pendingBrowserReconnects = new Map<string, { requestId: string; timestamp: number }>()

export async function handleGetHyperpodSessionAsync(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsedUrl = url.parse(req.url || '', true)
    const connectionKey = parsedUrl.query.connection_key as string
    const requestId = (parsedUrl.query.request_id as string) || 'initial-connection'

    if (!connectionKey) {
        res.writeHead(400, { 'Content-Type': 'text/plain' })
        res.end('Missing required query parameter: "connection_key"')
        return
    }

    try {
        // Check if a pending browser reconnection has delivered fresh credentials
        const pending = pendingBrowserReconnects.get(connectionKey)
        if (pending) {
            const freshEntry = await getHyperpodFreshEntry(connectionKey, pending.requestId)
            if (freshEntry) {
                pendingBrowserReconnects.delete(connectionKey)
                const body = {
                    SessionId: freshEntry.sessionId,
                    StreamUrl: freshEntry.url,
                    TokenValue: freshEntry.token,
                }
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify(body))
                return
            }
            // Still waiting — tell ProxyCommand to retry
            res.writeHead(202, { 'Content-Type': 'text/plain' })
            res.end('Browser reconnection in progress. Please retry.')
            return
        }

        const freshEntry = await getHyperpodFreshEntry(connectionKey, requestId)

        if (freshEntry) {
            const body = { SessionId: freshEntry.sessionId, StreamUrl: freshEntry.url, TokenValue: freshEntry.token }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(body))
            return
        }

        const status = await getHyperpodRequestStatus(connectionKey, requestId)
        if (status === 'pending') {
            res.writeHead(204)
            res.end()
            return
        }

        // consumed or not-started — trigger browser reconnection if refreshUrl available
        await triggerBrowserReconnectionAsync(connectionKey, res)
    } catch (err) {
        console.error('Error handling HyperPod session async request:', err)
        res.writeHead(500, { 'Content-Type': 'text/plain' })
        res.end('Unexpected error')
    }
}

async function triggerBrowserReconnectionAsync(connectionKey: string, res: ServerResponse): Promise<void> {
    try {
        const allMappings = await readHyperpodMapping()
        const mapping = allMappings.localCredential?.[connectionKey]

        if (!mapping?.refreshUrl) {
            res.writeHead(202, { 'Content-Type': 'text/plain' })
            res.end('Session is not ready yet. Please retry in a few seconds.')
            return
        }

        // The stored refreshUrl comes from a deeplink. Never pass an unvalidated URL to open(): on Windows it is
        // run by PowerShell.
        if (!isSafeReconnectUrl(mapping.refreshUrl, { allowQuery: false })) {
            console.error(`Invalid refreshUrl for ${connectionKey}`)
            res.writeHead(400, { 'Content-Type': 'text/plain' })
            res.end('Invalid reconnection URL.')
            return
        }

        const serverInfo = await readServerInfo()
        const reconnectRequestId = `${Date.now()}-${Math.random().toString(36).substring(2, 8)}`

        const callbackUrl = `http://localhost:${serverInfo.port}/refresh_token`
        const reconnectUrl = `${mapping.refreshUrl}?reconnect_callback_url=${encodeURIComponent(callbackUrl)}&reconnect_request_id=${encodeURIComponent(reconnectRequestId)}&connection_identifier=${encodeURIComponent(connectionKey)}`

        assertSafeReconnectUrl(reconnectUrl)
        pendingBrowserReconnects.set(connectionKey, { requestId: reconnectRequestId, timestamp: Date.now() })

        console.log(`Opening browser for HyperPod reconnection (async): ${connectionKey}`)
        await open(reconnectUrl)

        res.writeHead(202, { 'Content-Type': 'text/plain' })
        res.end('Browser reconnection initiated. Please retry.')
    } catch (err) {
        console.error(`Failed to trigger browser reconnection for ${connectionKey}:`, err)
        res.writeHead(202, { 'Content-Type': 'text/plain' })
        res.end('Session is not ready yet. Please retry in a few seconds.')
    }
}
