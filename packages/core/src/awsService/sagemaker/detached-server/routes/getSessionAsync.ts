/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

// Disabled: detached server files cannot import vscode.
/* eslint-disable aws-toolkits/no-console-log */
import { IncomingMessage, ServerResponse } from 'http'
import url from 'url'
import { SessionStore } from '../sessionStore'
import { open, readServerInfo, parseArn } from '../utils'
import { openErrorPage } from '../errorPage'
import { SmusDeeplinkSessionExpiredError } from '../../constants'
import { assertSafeReconnectUrl, isSafeReconnectUrl } from '../../deeplinkValidation'

export async function handleGetSessionAsync(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const parsedUrl = url.parse(req.url || '', true)
    const connectionIdentifier = parsedUrl.query.connection_identifier as string
    const requestId = parsedUrl.query.request_id as string

    if (!connectionIdentifier || !requestId) {
        res.writeHead(400, { 'Content-Type': 'text/plain' })
        res.end(
            `Missing required query parameters: "connection_identifier" (${connectionIdentifier}), "request_id" (${requestId})`
        )
        return
    }

    const store = new SessionStore()

    try {
        const freshEntry = await store.getFreshEntry(connectionIdentifier, requestId)

        if (freshEntry) {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(
                JSON.stringify({
                    SessionId: freshEntry.sessionId,
                    StreamUrl: freshEntry.url,
                    TokenValue: freshEntry.token,
                })
            )
            return
        }

        const status = await store.getStatus(connectionIdentifier, requestId)
        if (status === 'pending') {
            res.writeHead(204)
            res.end()
            return
        } else if (status === 'not-started') {
            const refreshUrl = await store.getRefreshUrl(connectionIdentifier)

            if (!refreshUrl) {
                console.log(`Session expired for connection: ${connectionIdentifier}`)

                // Clean up the expired connection entry
                try {
                    await store.cleanupExpiredConnection(connectionIdentifier)
                    console.log(`Cleaned up expired connection: ${connectionIdentifier}`)
                } catch (cleanupErr) {
                    console.error(`Failed to cleanup expired connection: ${cleanupErr}`)
                    // Continue with error response even if cleanup fails
                }

                await openErrorPage(SmusDeeplinkSessionExpiredError.title, SmusDeeplinkSessionExpiredError.message)
                res.writeHead(400, { 'Content-Type': 'application/json' })
                res.end(
                    JSON.stringify({
                        error: SmusDeeplinkSessionExpiredError.code,
                        message: SmusDeeplinkSessionExpiredError.shortMessage,
                    })
                )
                return
            }

            // The stored refreshUrl may come from a deeplink. Never pass an unvalidated URL to open(): on Windows it
            // is run by PowerShell.
            if (!isSafeReconnectUrl(refreshUrl, { allowQuery: false })) {
                console.error(`Invalid refreshUrl for connection: ${connectionIdentifier}`)
                res.writeHead(400, { 'Content-Type': 'text/plain' })
                res.end('Invalid reconnection URL.')
                return
            }

            // Open the browser to refresh the session.
            const isSMUS = await store.getIsSMUS(connectionIdentifier)
            const serverInfo = await readServerInfo()
            const { resourceName: spaceName } = parseArn(connectionIdentifier)

            const baseUrl = `${refreshUrl}/${encodeURIComponent(spaceName)}?remote_access_token_refresh=true&reconnect_identifier=${encodeURIComponent(
                connectionIdentifier
            )}&reconnect_request_id=${encodeURIComponent(requestId)}`

            // SMUS sends only port (Maxdome WAF blocks localhost URLs); SM AI sends full callback URL.
            const url = isSMUS
                ? `${baseUrl}&reconnect_callback_port=${encodeURIComponent(String(serverInfo.port))}`
                : `${baseUrl}&reconnect_callback_url=${encodeURIComponent(
                      `http://localhost:${serverInfo.port}/refresh_token`
                  )}`

            assertSafeReconnectUrl(url)
            await open(url)
            res.writeHead(202, { 'Content-Type': 'text/plain' })
            res.end('Session is not ready yet. Please retry in a few seconds.')
            await store.markPending(connectionIdentifier, requestId)
            return
        }
    } catch (err) {
        console.error('Error handling session async request:', err)
        res.writeHead(500, { 'Content-Type': 'text/plain' })
        res.end('Unexpected error')
    }
}
