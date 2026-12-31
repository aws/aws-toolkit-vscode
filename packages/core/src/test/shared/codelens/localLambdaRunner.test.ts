/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import * as http from 'http'
import { AddressInfo } from 'net'
import * as vscode from 'vscode'
import * as fsUtils from '../../../shared/filesystemUtilities'
import { SamCliBuildInvocation, SamCliBuildInvocationArguments } from '../../../shared/sam/cli/samCliBuild'
import * as localLambdaRunner from '../../../shared/sam/localLambdaRunner'
import { ChildProcessResult } from '../../../shared/utilities/processUtils'
import { FakeExtensionContext } from '../../fakeExtensionContext'
import { SamLaunchRequestArgs } from '../../../shared/sam/debugger/awsSamDebugger'
import { assertLogsContain } from '../../globalSetup.test'
import { ToolkitError } from '../../../shared/errors'
import { fs } from '../../../shared'
import { sleep, Timeout } from '../../../shared/utilities/timeoutUtils'

describe('localLambdaRunner', async function () {
    let tempDir: string
    before(async function () {
        await FakeExtensionContext.create()
    })

    beforeEach(async function () {
        tempDir = await fsUtils.makeTemporaryToolkitFolder()
    })

    afterEach(async function () {
        await fs.delete(tempDir, { recursive: true })
    })

    describe('attachDebugger', async function () {
        let actualRetries: number = 0

        beforeEach(async function () {
            actualRetries = 0
        })

        async function onWillRetry(): Promise<void> {
            actualRetries++
        }

        async function startDebuggingReturnsTrue(
            folder: vscode.WorkspaceFolder | undefined,
            nameOrConfiguration: string | vscode.DebugConfiguration
        ): Promise<boolean> {
            return Promise.resolve(true)
        }

        async function startDebuggingReturnsFalse(
            folder: vscode.WorkspaceFolder | undefined,
            nameOrConfiguration: string | vscode.DebugConfiguration
        ): Promise<boolean> {
            return Promise.resolve(false)
        }

        it('Successful attach has no retries', async function () {
            await localLambdaRunner.attachDebugger({
                debugConfig: {} as any as SamLaunchRequestArgs,
                onStartDebugging: startDebuggingReturnsTrue,
                onWillRetry,
            })

            assert.strictEqual(actualRetries, 0, 'Did not expect any retries when attaching debugger succeeds')
        })

        it('Successful attach logs that the debugger attached', async function () {
            await localLambdaRunner.attachDebugger({
                debugConfig: {} as any as SamLaunchRequestArgs,
                onStartDebugging: startDebuggingReturnsTrue,
                onWillRetry,
            })

            // match string 'AWS.output.sam.local.attach.success'
            assertLogsContain('Debugger attached', false, 'info')
        })

        it('Failure to attach throws an error', async function () {
            const results = localLambdaRunner.attachDebugger({
                debugConfig: {} as any as SamLaunchRequestArgs,
                onStartDebugging: startDebuggingReturnsFalse,
                onWillRetry,
            })

            await assert.rejects(results, /failed to attach debugger/i)
        })

        it('Uses a code for exceeding the retry limit', async function () {
            const results = await localLambdaRunner
                .attachDebugger({
                    debugConfig: {} as any as SamLaunchRequestArgs,
                    onStartDebugging: startDebuggingReturnsFalse,
                    onWillRetry,
                })
                .catch((e) => e)

            assert.ok(results instanceof ToolkitError)
            assert.strictEqual(results.code, 'DebuggerRetryLimit')
        })

        it('Does not fail if attach succeeds during retries', async function () {
            await localLambdaRunner.attachDebugger({
                debugConfig: {} as any as SamLaunchRequestArgs,
                onStartDebugging: async (
                    folder: vscode.WorkspaceFolder | undefined,
                    nameOrConfiguration: string | vscode.DebugConfiguration
                ): Promise<boolean> => {
                    const retVal = actualRetries === 0 ? true : undefined

                    return retVal!
                },
                onWillRetry,
            })
        })
    })

    describe('executeSamBuild', function () {
        const failedChildProcess: ChildProcessResult = {
            exitCode: 1,
            error: new Error('you are already dead'),
            stdout: 'friendly failure message',
            stderr: 'big ugly failure message',
        }

        const successfulChildProcess: ChildProcessResult = {
            exitCode: 0,
            error: undefined,
            stdout: 'everything sunny all the time always',
            stderr: 'nothing to report',
        }

        function generateSamBuildParams(isSuccessfulBuild: boolean): SamCliBuildInvocationArguments {
            return {
                buildDir: tempDir,
                baseDir: tempDir,
                templatePath: tempDir,
                manifestPath: undefined, // not needed for testing
                invoker: {
                    stop: () => {},
                    invoke: async (): Promise<ChildProcessResult> =>
                        isSuccessfulBuild ? successfulChildProcess : failedChildProcess,
                },
                environmentVariables: undefined,
                useContainer: false,
                skipPullImage: true,
            }
        }

        it('fails when the child process returns a nonzero exit code', async function () {
            const samArgs = generateSamBuildParams(false)
            await assert.rejects(new SamCliBuildInvocation(samArgs).execute())
        })

        it('succeeds when the child process returns with an exit code of 0', async function () {
            const samArgs = generateSamBuildParams(true)
            assert.strictEqual(await new SamCliBuildInvocation(samArgs).execute(), 0)
        })
    })

    describe('requestLocalApi', function () {
        const api = { path: '/hello', httpMethod: 'get' as const }
        const retryDelay = 20
        let server: http.Server | undefined
        let timeout: Timeout
        let statuses: number[]
        let requestCount: number

        /** Reserves a free port, so a request to it is refused until {@link listen} is called. */
        async function freePort(): Promise<number> {
            const probe = http.createServer()
            await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
            const port = (probe.address() as AddressInfo).port
            await new Promise<void>((resolve) => probe.close(() => resolve()))
            return port
        }

        /** Answers each request with the next status in {@link statuses}, repeating the last one. */
        async function listen(port: number): Promise<void> {
            server = http.createServer((_req, res) => {
                const status = statuses[Math.min(requestCount, statuses.length - 1)]
                requestCount++
                res.writeHead(status)
                res.end()
            })
            await new Promise<void>((resolve) => server!.listen(port, '127.0.0.1', resolve))
        }

        beforeEach(function () {
            timeout = new Timeout(10_000)
            statuses = [200]
            requestCount = 0
        })

        afterEach(async function () {
            timeout.dispose()
            if (server) {
                await new Promise<void>((resolve) => server!.close(() => resolve()))
                server = undefined
            }
        })

        it('retries until the local API starts listening, then stops', async function () {
            const port = await freePort()
            setTimeout(() => void listen(port), 300)

            await localLambdaRunner.requestLocalApi(timeout, api, port, undefined, retryDelay)
            assert.strictEqual(requestCount, 1)

            await sleep(retryDelay * 10)
            assert.strictEqual(requestCount, 1, 'no request may be sent after requestLocalApi resolves')
        })

        it('retries "not ready" responses', async function () {
            statuses = [502, 503, 200]
            const port = await freePort()
            await listen(port)

            await localLambdaRunner.requestLocalApi(timeout, api, port, undefined, retryDelay)
            assert.strictEqual(requestCount, 3)
        })

        it('fails without retrying on 403', async function () {
            statuses = [403]
            const port = await freePort()
            await listen(port)

            await assert.rejects(
                localLambdaRunner.requestLocalApi(timeout, api, port, undefined, retryDelay),
                /Local API failed to respond to path: \/hello/
            )
            assert.strictEqual(requestCount, 1)
        })

        it('stops retrying once the timeout is cancelled', async function () {
            statuses = [503]
            const port = await freePort()
            await listen(port)

            const request = localLambdaRunner.requestLocalApi(timeout, api, port, undefined, retryDelay)
            await sleep(retryDelay * 5)
            const countAtCancel = requestCount
            timeout.cancel()
            await assert.rejects(request)

            await sleep(retryDelay * 10)
            assert.ok(
                requestCount <= countAtCancel + 1,
                `no request may be sent after the timeout completes: ${countAtCancel} at cancel, ${requestCount} after`
            )
        })
    })
})
