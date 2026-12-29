/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import { once as onceEvent } from 'events'
import { createServer } from 'http'
import { AddressInfo } from 'net'
import { requestLocalApiWithRetry } from '../../../shared/sam/localApiRequest'

describe('requestLocalApiWithRetry', function () {
    for (const method of ['GET', 'POST'] as const) {
        it(`sends ${method} after the local server starts`, async function () {
            const requests: string[] = []
            const server = createServer(async (req, res) => {
                let body = ''
                for await (const chunk of req) {
                    body += chunk
                }
                requests.push(`${req.method} ${body}`)
                res.end('ok')
            })
            await onceEvent(server.listen(0, '127.0.0.1'), 'listening')
            const { port } = server.address() as AddressInfo
            await onceEvent(server.close(), 'close')

            let retries = 0
            const json = method === 'POST' ? { value: 42 } : undefined
            try {
                await requestLocalApiWithRetry(
                    `http://127.0.0.1:${port}/`,
                    { method, json },
                    async (error, attempt) => {
                        assert.strictEqual(error.code, 'ECONNREFUSED')
                        assert.strictEqual(attempt, ++retries)
                        if (attempt !== 1) {
                            return false
                        }
                        await onceEvent(server.listen(port, '127.0.0.1'), 'listening')
                        return true
                    }
                )
            } finally {
                if (server.listening) {
                    await onceEvent(server.close(), 'close')
                }
            }

            assert.strictEqual(retries, 1)
            assert.deepStrictEqual(requests, [`${method} ${json ? JSON.stringify(json) : ''}`])
        })
    }

    it('surfaces a terminal HTTP response without retrying', async function () {
        let requests = 0
        const server = createServer((_req, res) => {
            requests++
            res.writeHead(403).end()
        })
        await onceEvent(server.listen(0, '127.0.0.1'), 'listening')
        const { port } = server.address() as AddressInfo

        try {
            await assert.rejects(
                requestLocalApiWithRetry(`http://127.0.0.1:${port}/`, {}, async (error) => {
                    assert.strictEqual(error.response?.statusCode, 403)
                    return false
                }),
                /403/
            )
        } finally {
            await onceEvent(server.close(), 'close')
        }
        assert.strictEqual(requests, 1)
    })
})
