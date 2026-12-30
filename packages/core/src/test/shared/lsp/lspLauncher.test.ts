/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import sinon from 'sinon'
import {
    LspLauncher,
    LspLauncherConfig,
    LspInstallationInvalidator,
    LspServerResolver,
    LanguageClientFactoryContext,
} from '../../../shared/lsp/lspLauncher'
import { CloseAction, ErrorAction, LanguageClient } from 'vscode-languageclient/node'

describe('LspLauncher', function () {
    let sandbox: sinon.SinonSandbox

    beforeEach(function () {
        sandbox = sinon.createSandbox()
    })

    afterEach(function () {
        sandbox.restore()
    })

    function createMockClient(shouldFailStart = false): LanguageClient {
        const client = {
            start: shouldFailStart ? sandbox.stub().rejects(new Error('start failed')) : sandbox.stub().resolves(),
            stop: sandbox.stub().resolves(),
            dispose: sandbox.stub().resolves(),
            isRunning: () => true,
        } as unknown as LanguageClient
        return client
    }

    function createConfig(overrides?: Partial<LspLauncherConfig>): LspLauncherConfig {
        const invalidateSpy = sandbox.stub()
        const resolver: LspServerResolver = {
            serverExecutable: sandbox.stub().resolves('/path/to/server.js'),
            serverRootDir: sandbox.stub().resolves('/path/to'),
        }
        const invalidator: LspInstallationInvalidator = {
            invalidateResolvedInstallation: invalidateSpy,
        }

        return {
            name: 'test-lsp',
            resolver,
            invalidator,
            clientFactory: sandbox.stub().resolves(createMockClient()),
            ...overrides,
        }
    }

    describe('start', function () {
        it('starts client successfully on first attempt', async function () {
            const config = createConfig()
            const launcher = new LspLauncher(config)

            const client = await launcher.start()

            assert.ok(client)
            assert.ok((client.start as sinon.SinonStub).calledOnce)
        })

        it('calls clientFactory with server path, root dir, and the shared error handler', async function () {
            const config = createConfig()
            const launcher = new LspLauncher(config)

            await launcher.start()

            const [context] = (config.clientFactory as sinon.SinonStub).firstCall.args as [LanguageClientFactoryContext]
            assert.strictEqual(context.serverPath, '/path/to/server.js')
            assert.strictEqual(context.serverRootDir, '/path/to')
            assert.strictEqual(typeof context.errorHandler.error, 'function')
            assert.strictEqual(typeof context.errorHandler.closed, 'function')
        })

        it('routes client errors to onError and keeps the client running', async function () {
            const onError = sandbox.stub()
            const config = createConfig({ onError })
            const launcher = new LspLauncher(config)
            await launcher.start()
            const [{ errorHandler }] = (config.clientFactory as sinon.SinonStub).firstCall.args as [
                LanguageClientFactoryContext,
            ]

            const err = new Error('transport')
            const result = await errorHandler.error(err, undefined, 1)

            assert.ok(onError.calledOnceWith(err, undefined, 1))
            assert.strictEqual(result.action, ErrorAction.Continue)
        })

        it('reports an unexpected close after start to onServerStopped and does not auto-restart', async function () {
            const onServerStopped = sandbox.stub()
            const config = createConfig({ onServerStopped })
            const launcher = new LspLauncher(config)
            await launcher.start()
            const [{ errorHandler }] = (config.clientFactory as sinon.SinonStub).firstCall.args as [
                LanguageClientFactoryContext,
            ]

            const result = await errorHandler.closed()

            assert.ok(onServerStopped.calledOnce)
            assert.strictEqual(result.action, CloseAction.DoNotRestart)
        })

        it('does not report a stop that the launcher itself requested', async function () {
            const onServerStopped = sandbox.stub()
            const launcher = new LspLauncher(createConfig({ onServerStopped }))
            await launcher.start()

            await launcher.stop()

            assert.strictEqual(onServerStopped.callCount, 0)
        })

        it('calls onStarted hook after successful start', async function () {
            const onStarted = sandbox.stub().resolves()
            const config = createConfig({ onStarted })
            const launcher = new LspLauncher(config)

            await launcher.start()

            assert.ok(onStarted.calledOnce)
        })

        it('returns existing running client on later start calls', async function () {
            const config = createConfig()
            const launcher = new LspLauncher(config)

            const client1 = await launcher.start()
            const client2 = await launcher.start()

            assert.strictEqual(client1, client2)
            // clientFactory should only be called once
            assert.strictEqual((config.clientFactory as sinon.SinonStub).callCount, 1)
        })
    })

    describe('disposed guard', function () {
        it('throws when starting a disposed launcher', async function () {
            const config = createConfig()
            const launcher = new LspLauncher(config)

            launcher.dispose()

            await assert.rejects(launcher.start(), /cannot start a disposed launcher/)
        })
    })

    describe('retry on failure', function () {
        /**
         * Creates a clientFactory that fails for the first N calls then succeeds.
         * Returns the factory stub and a callCount accessor.
         */
        function failingThenSucceedingFactory(failCount: number) {
            let callCount = 0
            const factory = sandbox.stub().callsFake(async () => {
                callCount++
                if (callCount <= failCount) {
                    return createMockClient(true)
                }
                return createMockClient(false)
            })
            return { factory, getCallCount: () => callCount }
        }

        it('retries exactly once after first start failure', async function () {
            const { factory, getCallCount } = failingThenSucceedingFactory(1)
            const config = createConfig({ clientFactory: factory })
            const launcher = new LspLauncher(config)

            const client = await launcher.start()

            assert.ok(client)
            assert.strictEqual(getCallCount(), 2)
        })

        it('invalidates installation before retry', async function () {
            const { factory } = failingThenSucceedingFactory(1)
            const config = createConfig({ clientFactory: factory })
            const launcher = new LspLauncher(config)

            await launcher.start()

            assert.ok((config.invalidator.invalidateResolvedInstallation as sinon.SinonStub).calledOnce)
        })

        it('best-effort stops the failed candidate client', async function () {
            const failingClient = createMockClient(true)
            let callCount = 0
            const clientFactory = sandbox.stub().callsFake(async () => {
                callCount++
                if (callCount === 1) {
                    return failingClient
                }
                return createMockClient(false)
            })

            const config = createConfig({ clientFactory })
            const launcher = new LspLauncher(config)

            await launcher.start()

            assert.ok((failingClient.stop as sinon.SinonStub).calledOnce)
            assert.ok((failingClient.dispose as sinon.SinonStub).calledOnce)
        })

        it('treats a client whose start() resolved without reaching running as a start failure', async function () {
            const deadClient = { ...createMockClient(false), isRunning: () => false } as unknown as LanguageClient
            let callCount = 0
            const clientFactory = sandbox.stub().callsFake(async () => {
                callCount++
                return callCount === 1 ? deadClient : createMockClient(false)
            })

            const config = createConfig({ clientFactory })
            const launcher = new LspLauncher(config)
            const client = await launcher.start()

            assert.notStrictEqual(client, deadClient)
            assert.strictEqual(clientFactory.callCount, 2)
            assert.ok((deadClient.dispose as sinon.SinonStub).calledOnce)
            assert.ok((config.invalidator.invalidateResolvedInstallation as sinon.SinonStub).calledOnce)
        })

        it('reports LspStartFailed, caused by LspClientNotRunning, when the retried client is not running either', async function () {
            const clientFactory = sandbox
                .stub()
                .callsFake(
                    async () => ({ ...createMockClient(false), isRunning: () => false }) as unknown as LanguageClient
                )

            const launcher = new LspLauncher(createConfig({ clientFactory }))

            await assert.rejects(launcher.start(), (err: any) => {
                assert.strictEqual(err.code, 'LspStartFailed')
                const codes: string[] = []
                for (let e = err; e; e = e.cause) {
                    codes.push(e.code)
                }
                assert.ok(codes.includes('LspClientNotRunning'), `cause chain: ${codes.join(', ')}`)
                return true
            })
            assert.strictEqual(clientFactory.callCount, 2)
        })

        it('throws after retry also fails', async function () {
            const clientFactory = sandbox.stub().callsFake(async () => createMockClient(true))

            const config = createConfig({ clientFactory })
            const launcher = new LspLauncher(config)

            await assert.rejects(launcher.start(), /failed to start language server after retry/)
        })

        it('calls invalidate exactly once even when retry fails', async function () {
            const clientFactory = sandbox.stub().callsFake(async () => createMockClient(true))

            const config = createConfig({ clientFactory })
            const launcher = new LspLauncher(config)

            try {
                await launcher.start()
            } catch {
                // expected
            }

            assert.strictEqual((config.invalidator.invalidateResolvedInstallation as sinon.SinonStub).callCount, 1)
        })
    })

    describe('onStarted failure cleanup', function () {
        it('propagates onStarted failure without invalidation/retry, cleaning up the client', async function () {
            const client = createMockClient(false)
            const clientFactory = sandbox.stub().resolves(client)
            const onStarted = sandbox.stub().rejects(new Error('onStarted hook exploded'))

            const config = createConfig({ clientFactory, onStarted })
            const launcher = new LspLauncher(config)

            await assert.rejects(launcher.start(), /onStarted hook exploded/)

            assert.ok((client.stop as sinon.SinonStub).calledOnce)
            assert.ok((client.dispose as sinon.SinonStub).calledOnce)
            assert.strictEqual((clientFactory as sinon.SinonStub).callCount, 1)
            assert.strictEqual((config.invalidator.invalidateResolvedInstallation as sinon.SinonStub).callCount, 0)
            assert.strictEqual(launcher.getClient(), undefined)
        })

        it('does not leak partial state when onStarted fails', async function () {
            const client = createMockClient(false)
            const onStarted = sandbox.stub().rejects(new Error('hook always fails'))
            const clientFactory = sandbox.stub().resolves(client)

            const config = createConfig({ clientFactory, onStarted })
            const launcher = new LspLauncher(config)

            try {
                await launcher.start()
            } catch {
                // expected
            }

            // Client should have no residual state
            assert.strictEqual(launcher.getClient(), undefined)
        })
    })

    describe('non-process-start failures propagate without repair', function () {
        it('does not invalidate or create a client when the resolver fails', async function () {
            const resolver: LspServerResolver = {
                serverExecutable: sandbox.stub().rejects(new Error('resolve/install failed')),
                serverRootDir: sandbox.stub().resolves('/path/to'),
            }
            const config = createConfig({ resolver })
            const launcher = new LspLauncher(config)

            await assert.rejects(launcher.start(), /resolve\/install failed/)

            assert.strictEqual((config.invalidator.invalidateResolvedInstallation as sinon.SinonStub).callCount, 0)
            assert.strictEqual((config.clientFactory as sinon.SinonStub).callCount, 0)
        })
    })

    describe('deduplication', function () {
        it('deduplicates concurrent start calls', async function () {
            let resolveStart: () => void
            const startPromise = new Promise<void>((resolve) => {
                resolveStart = resolve
            })

            const client = {
                start: sandbox.stub().callsFake(async () => {
                    await startPromise
                }),
                stop: sandbox.stub().resolves(),
                isRunning: () => true,
            } as unknown as LanguageClient

            const clientFactory = sandbox.stub().resolves(client)
            const config = createConfig({ clientFactory })
            const launcher = new LspLauncher(config)

            // Start two concurrent calls
            const promise1 = launcher.start()
            const promise2 = launcher.start()

            // Resolve the pending start
            resolveStart!()

            const [result1, result2] = await Promise.all([promise1, promise2])

            // Both should get the same client
            assert.strictEqual(result1, result2)
            // Factory should only be called once
            assert.strictEqual(clientFactory.callCount, 1)
        })

        it('allows new start after previous completes and is stopped', async function () {
            const config = createConfig()
            const launcher = new LspLauncher(config)

            await launcher.start()
            await launcher.stop()

            // Start again — should work
            const client = await launcher.start()
            assert.ok(client)
            assert.strictEqual((config.clientFactory as sinon.SinonStub).callCount, 2)
        })
    })

    describe('stop and dispose', function () {
        it('stops the client', async function () {
            const config = createConfig()
            const launcher = new LspLauncher(config)

            const client = await launcher.start()
            await launcher.stop()

            assert.ok((client.stop as sinon.SinonStub).calledOnce)
            assert.ok((client.dispose as sinon.SinonStub).calledOnce)
            assert.strictEqual(launcher.getClient(), undefined)
        })

        it('dispose stops the client and marks as disposed', async function () {
            const config = createConfig()
            const launcher = new LspLauncher(config)

            await launcher.start()
            launcher.dispose()

            // dispose is fire-and-forget; just ensure no errors
            // And subsequent start should throw
            await assert.rejects(launcher.start(), /cannot start a disposed launcher/)
        })
    })

    describe('dispose during in-flight start', function () {
        it('stops and does not retain a client that finishes after disposal', async function () {
            let releaseStart!: () => void
            const startGate = new Promise<void>((resolve) => {
                releaseStart = resolve
            })
            const client = {
                start: sandbox.stub().callsFake(async () => {
                    await startGate
                }),
                stop: sandbox.stub().resolves(),
                dispose: sandbox.stub().resolves(),
                isRunning: () => true,
            } as unknown as LanguageClient
            const clientFactory = sandbox.stub().resolves(client)
            const launcher = new LspLauncher(createConfig({ clientFactory }))

            const startCall = launcher.start()
            launcher.dispose()
            releaseStart()

            await assert.rejects(startCall, /disposed during start/)
            assert.ok((client.stop as sinon.SinonStub).calledOnce)
            assert.ok((client.dispose as sinon.SinonStub).calledOnce)
            assert.strictEqual(launcher.getClient(), undefined)
        })

        it('does not return a client when disposal races with onStarted', async function () {
            let releaseHook!: () => void
            let markHookStarted!: () => void
            const hookStarted = new Promise<void>((resolve) => {
                markHookStarted = resolve
            })
            const hookGate = new Promise<void>((resolve) => {
                releaseHook = resolve
            })
            const client = createMockClient()
            const onStarted = sandbox.stub().callsFake(async () => {
                markHookStarted()
                await hookGate
            })
            const launcher = new LspLauncher(
                createConfig({ clientFactory: sandbox.stub().resolves(client), onStarted })
            )

            const startCall = launcher.start()
            await hookStarted
            launcher.dispose()
            releaseHook()

            await assert.rejects(startCall, /disposed during start/)
            assert.ok((client.stop as sinon.SinonStub).calledOnce)
            assert.ok((client.dispose as sinon.SinonStub).calledOnce)
            assert.strictEqual(launcher.getClient(), undefined)
        })

        it('does not re-resolve (re-download) the server when disposed during invalidate-and-retry', async function () {
            let releaseInvalidate!: () => void
            let markInvalidateStarted!: () => void
            const invalidateStarted = new Promise<void>((resolve) => {
                markInvalidateStarted = resolve
            })
            const invalidateGate = new Promise<void>((resolve) => {
                releaseInvalidate = resolve
            })
            const serverExecutable = sandbox.stub().resolves('/path/to/server.js')
            const invalidator: LspInstallationInvalidator = {
                invalidateResolvedInstallation: sandbox.stub().callsFake(async () => {
                    markInvalidateStarted()
                    await invalidateGate
                }),
            }
            const clientFactory = sandbox.stub().resolves(createMockClient(true))
            const launcher = new LspLauncher(
                createConfig({
                    resolver: { serverExecutable, serverRootDir: sandbox.stub().resolves('/path/to') },
                    invalidator,
                    clientFactory,
                })
            )

            const startCall = launcher.start()
            await invalidateStarted
            launcher.dispose()
            releaseInvalidate()

            await assert.rejects(startCall, /disposed during start/)
            assert.strictEqual(serverExecutable.callCount, 1, 'the retry must not resolve the server again')
            assert.strictEqual(clientFactory.callCount, 1, 'the retry must not create another client')
        })
    })
})
