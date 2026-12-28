/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert'
import * as sinon from 'sinon'
import { HooksManager } from '../../../../awsService/cloudformation/hooks/hooksManager'

describe('HooksManager', () => {
    let sandbox: sinon.SinonSandbox
    let manager: HooksManager
    let mockClient: any

    beforeEach(() => {
        sandbox = sinon.createSandbox()
        mockClient = {
            sendRequest: sandbox.stub().resolves({
                hooks: [
                    { typeName: 'Private::Guard::S3Check', typeArn: 'arn:1', description: 'S3 encryption check' },
                    { typeName: 'Private::Guard::IAMCheck', typeArn: 'arn:2' },
                ],
                nextToken: undefined,
            }),
        }
        manager = new HooksManager(mockClient)
    })

    afterEach(() => {
        manager.dispose()
        sandbox.restore()
    })

    describe('lazy loading', () => {
        it('should not load hooks on construction', () => {
            assert.strictEqual(mockClient.sendRequest.called, false)
        })

        it('should return empty array when not loaded', () => {
            assert.deepStrictEqual(manager.get(), [])
        })

        it('should report not loaded initially', () => {
            assert.strictEqual(manager.isLoaded(), false)
        })

        it('should load hooks once across repeated ensureLoaded calls', async () => {
            await manager.ensureLoaded()
            await manager.ensureLoaded()

            assert.strictEqual(mockClient.sendRequest.calledOnce, true)
            assert.strictEqual(manager.isLoaded(), true)
            assert.deepStrictEqual(
                manager.get().map((h) => h.typeName),
                ['Private::Guard::S3Check', 'Private::Guard::IAMCheck']
            )
        })
    })

    describe('pagination', () => {
        it('should report hasMore when nextToken exists', async () => {
            mockClient.sendRequest.resolves({
                hooks: [{ typeName: 'Hook1', typeArn: 'arn:1' }],
                nextToken: 'page-2',
            })

            await manager.ensureLoaded()
            assert.strictEqual(manager.hasMore(), true)
        })

        it('should report no more when nextToken is undefined', async () => {
            await manager.ensureLoaded()
            assert.strictEqual(manager.hasMore(), false)
        })

        it('should append hooks on loadMore', async () => {
            mockClient.sendRequest.resolves({
                hooks: [{ typeName: 'Hook1', typeArn: 'arn:1' }],
                nextToken: 'page-2',
            })
            await manager.ensureLoaded()

            mockClient.sendRequest.resolves({
                hooks: [
                    { typeName: 'Hook1', typeArn: 'arn:1' },
                    { typeName: 'Hook2', typeArn: 'arn:2' },
                ],
                nextToken: undefined,
            })
            await manager.loadMore()

            const hooks = manager.get()
            assert.strictEqual(hooks.length, 2)
            assert.strictEqual(hooks[1].typeName, 'Hook2')
        })
    })

    describe('clear', () => {
        beforeEach(async () => {
            await manager.ensureLoaded()
        })

        it('should clear hooks', () => {
            manager.clear()
            assert.deepStrictEqual(manager.get(), [])
        })

        it('should reset loaded state', () => {
            manager.clear()
            assert.strictEqual(manager.isLoaded(), false)
        })

        it('should reset hasMore', () => {
            manager.clear()
            assert.strictEqual(manager.hasMore(), false)
        })

        it('should allow reload after clear', async () => {
            manager.clear()
            mockClient.sendRequest.resetHistory()
            await manager.ensureLoaded()
            assert.strictEqual(mockClient.sendRequest.calledOnce, true)
        })
    })

    describe('refresh', () => {
        it('should reload from scratch', async () => {
            await manager.ensureLoaded()
            mockClient.sendRequest.resetHistory()
            mockClient.sendRequest.resolves({
                hooks: [{ typeName: 'NewHook', typeArn: 'arn:new' }],
                nextToken: undefined,
            })

            await manager.refresh()

            const hooks = manager.get()
            assert.strictEqual(hooks.length, 1)
            assert.strictEqual(hooks[0].typeName, 'NewHook')
        })

        it('should send a single request', async () => {
            await manager.ensureLoaded()
            mockClient.sendRequest.resetHistory()
            const listener = sandbox.stub().callsFake(() => manager.ensureLoaded())
            manager.addListener(listener)

            await manager.refresh()

            assert.strictEqual(mockClient.sendRequest.calledOnce, true)
            assert.strictEqual(listener.calledOnce, true)
        })
    })

    describe('listeners', () => {
        it('should notify after hooks load', async () => {
            const listener = sandbox.stub()
            manager.addListener(listener)

            await manager.ensureLoaded()

            assert.strictEqual(listener.calledOnce, true)
            assert.strictEqual(listener.firstCall.args[0].length, 2)
        })

        it('should notify after loadMore', async () => {
            mockClient.sendRequest.resolves({ hooks: [{ typeName: 'Hook1', typeArn: 'arn:1' }], nextToken: 'page-2' })
            await manager.ensureLoaded()
            const listener = sandbox.stub()
            manager.addListener(listener)

            await manager.loadMore()

            assert.strictEqual(listener.calledOnce, true)
        })

        it('should notify with an empty list on clear', async () => {
            await manager.ensureLoaded()
            const listener = sandbox.stub()
            manager.addListener(listener)

            manager.clear()

            assert.strictEqual(listener.calledOnce, true)
            assert.deepStrictEqual(listener.firstCall.args[0], [])
        })

        it('should notify with an empty list when loading fails', async () => {
            mockClient.sendRequest.rejects(new Error('AccessDenied'))
            const listener = sandbox.stub()
            manager.addListener(listener)

            await manager.ensureLoaded()

            assert.strictEqual(listener.calledOnce, true)
            assert.deepStrictEqual(listener.firstCall.args[0], [])
            assert.strictEqual(manager.isLoaded(), false)
        })

        it('should clear the previous hooks when refresh fails', async () => {
            await manager.ensureLoaded()
            mockClient.sendRequest.rejects(new Error('AccessDenied'))
            const listener = sandbox.stub()
            manager.addListener(listener)

            await manager.refresh()

            assert.strictEqual(listener.calledOnce, true)
            assert.deepStrictEqual(listener.firstCall.args[0], [])
            assert.deepStrictEqual(manager.get(), [])
            assert.strictEqual(manager.hasMore(), false)
        })
    })

    describe('failed loads', () => {
        beforeEach(() => {
            mockClient.sendRequest.rejects(new Error('AccessDenied'))
        })

        it('should not retry on ensureLoaded after a failed load', async () => {
            await manager.ensureLoaded()
            await manager.ensureLoaded()

            assert.strictEqual(mockClient.sendRequest.callCount, 1)
        })

        it('should not request again when a listener redraws after a failed load', async () => {
            const listener = sandbox.spy(() => void manager.ensureLoaded())
            manager.addListener(listener)

            await manager.ensureLoaded()
            await manager.ensureLoaded()

            assert.strictEqual(mockClient.sendRequest.callCount, 1)
            assert.strictEqual(listener.callCount, 1)
        })

        it('should retry on refresh after a failed load', async () => {
            await manager.ensureLoaded()
            mockClient.sendRequest.resolves({ hooks: [{ typeName: 'Hook1', typeArn: 'arn:1' }] })

            await manager.refresh()

            assert.strictEqual(mockClient.sendRequest.callCount, 2)
            assert.strictEqual(manager.isLoaded(), true)
        })

        it('should retry after clear following a failed load', async () => {
            await manager.ensureLoaded()
            mockClient.sendRequest.resolves({ hooks: [{ typeName: 'Hook1', typeArn: 'arn:1' }] })

            manager.clear()
            await manager.ensureLoaded()

            assert.strictEqual(mockClient.sendRequest.callCount, 2)
            assert.strictEqual(manager.get().length, 1)
        })

        it('should keep the loaded hooks when loadMore fails', async () => {
            mockClient.sendRequest.resolves({ hooks: [{ typeName: 'Hook1', typeArn: 'arn:1' }], nextToken: 'page-2' })
            await manager.ensureLoaded()
            mockClient.sendRequest.rejects(new Error('Rate exceeded'))
            const listener = sandbox.stub()
            manager.addListener(listener)

            await manager.loadMore()

            assert.strictEqual(manager.get().length, 1)
            assert.strictEqual(manager.isLoaded(), true)
            assert.strictEqual(manager.hasMore(), true)
            assert.strictEqual(listener.called, false)
        })
    })

    describe('concurrent loads', () => {
        it('should share one request between concurrent ensureLoaded calls', async () => {
            await Promise.all([manager.ensureLoaded(), manager.ensureLoaded(), manager.ensureLoaded()])

            assert.strictEqual(mockClient.sendRequest.callCount, 1)
        })

        it('should notify once for concurrent ensureLoaded calls', async () => {
            const listener = sandbox.stub()
            manager.addListener(listener)

            await Promise.all([manager.ensureLoaded(), manager.ensureLoaded()])

            assert.strictEqual(listener.callCount, 1)
        })

        it('should share the refresh request with ensureLoaded calls made during it', async () => {
            await manager.ensureLoaded()
            mockClient.sendRequest.resetHistory()

            await Promise.all([manager.refresh(), manager.ensureLoaded()])

            assert.strictEqual(mockClient.sendRequest.callCount, 1)
        })

        it('should start a new request after clear while a load is pending', async () => {
            let resolveOld: (value: unknown) => void = () => {}
            mockClient.sendRequest.onFirstCall().returns(
                new Promise((resolve) => {
                    resolveOld = resolve
                })
            )
            const pending = manager.ensureLoaded()

            manager.clear()
            const fresh = manager.ensureLoaded()
            resolveOld({ hooks: [{ typeName: 'Private::Guard::OldRegion', typeArn: 'arn:old' }] })
            await Promise.all([pending, fresh])

            assert.strictEqual(mockClient.sendRequest.callCount, 2)
            assert.deepStrictEqual(
                manager.get().map((h) => h.typeName),
                ['Private::Guard::S3Check', 'Private::Guard::IAMCheck']
            )
        })
    })

    describe('stale responses', () => {
        it('should discard a response that resolves after clear', async () => {
            let resolveOld: (value: unknown) => void = () => {}
            mockClient.sendRequest.onFirstCall().returns(
                new Promise((resolve) => {
                    resolveOld = resolve
                })
            )
            const pending = manager.ensureLoaded()

            manager.clear()
            resolveOld({ hooks: [{ typeName: 'Private::Guard::OldRegion', typeArn: 'arn:old' }], nextToken: 'x' })
            await pending

            assert.strictEqual(manager.isLoaded(), false)
            assert.deepStrictEqual(manager.get(), [])
            assert.strictEqual(manager.hasMore(), false)
        })

        it('should load the new list after a discarded response', async () => {
            let resolveOld: (value: unknown) => void = () => {}
            mockClient.sendRequest.onFirstCall().returns(
                new Promise((resolve) => {
                    resolveOld = resolve
                })
            )
            mockClient.sendRequest
                .onSecondCall()
                .resolves({ hooks: [{ typeName: 'Private::Guard::NewRegion', typeArn: 'arn:new' }] })
            const pending = manager.ensureLoaded()

            manager.clear()
            await manager.ensureLoaded()
            resolveOld({ hooks: [{ typeName: 'Private::Guard::OldRegion', typeArn: 'arn:old' }] })
            await pending

            assert.deepStrictEqual(
                manager.get().map((h) => h.typeName),
                ['Private::Guard::NewRegion']
            )
        })

        it('should discard an error that arrives after clear', async () => {
            let rejectOld: (reason: unknown) => void = () => {}
            mockClient.sendRequest.onFirstCall().returns(
                new Promise((_resolve, reject) => {
                    rejectOld = reject
                })
            )
            mockClient.sendRequest.onSecondCall().resolves({ hooks: [{ typeName: 'Hook1', typeArn: 'arn:1' }] })
            const pending = manager.ensureLoaded()

            manager.clear()
            await manager.ensureLoaded()
            rejectOld(new Error('expired'))
            await pending

            assert.strictEqual(manager.isLoaded(), true)
            assert.strictEqual(manager.get().length, 1)
        })
    })

    describe('cached configuration', () => {
        beforeEach(() => {
            mockClient.sendRequest = sandbox.stub().resolves({ configuration: '{"a":1}' })
        })

        it('should fetch a configuration once across repeated reads', async () => {
            const first = await manager.getCachedConfiguration('Hook1')
            const second = await manager.getCachedConfiguration('Hook1')

            assert.strictEqual(first, '{"a":1}')
            assert.strictEqual(second, '{"a":1}')
            assert.strictEqual(mockClient.sendRequest.callCount, 1)
        })

        it('should share one request between concurrent reads', async () => {
            await Promise.all([manager.getCachedConfiguration('Hook1'), manager.getCachedConfiguration('Hook1')])

            assert.strictEqual(mockClient.sendRequest.callCount, 1)
        })

        it('should cache each hook separately', async () => {
            await manager.getCachedConfiguration('Hook1')
            await manager.getCachedConfiguration('Hook2')

            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })

        it('should always fetch through getConfiguration', async () => {
            await manager.getCachedConfiguration('Hook1')
            await manager.getConfiguration('Hook1')

            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })

        it('should refetch after invalidateConfigurations', async () => {
            await manager.getCachedConfiguration('Hook1')
            manager.invalidateConfigurations()
            await manager.getCachedConfiguration('Hook1')

            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })

        it('should refetch after clear', async () => {
            await manager.getCachedConfiguration('Hook1')
            manager.clear()
            await manager.getCachedConfiguration('Hook1')

            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })

        it('should retry after a failed read', async () => {
            mockClient.sendRequest.onFirstCall().rejects(new Error('Rate exceeded'))

            await assert.rejects(manager.getCachedConfiguration('Hook1'), /Rate exceeded/)
            const retried = await manager.getCachedConfiguration('Hook1')

            assert.strictEqual(retried, '{"a":1}')
            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })
    })

    describe('stale configuration responses', () => {
        let resolveOld: (value: unknown) => void
        let rejectOld: (reason: unknown) => void

        beforeEach(() => {
            mockClient.sendRequest = sandbox.stub()
            mockClient.sendRequest.onFirstCall().returns(
                new Promise((resolve, reject) => {
                    resolveOld = resolve
                    rejectOld = reject
                })
            )
            mockClient.sendRequest.onSecondCall().resolves({ configuration: '{"region":"new"}' })
        })

        it('should not return a configuration that resolves after invalidateConfigurations', async () => {
            const pending = manager.getCachedConfiguration('Hook1')

            manager.invalidateConfigurations()
            resolveOld({ configuration: '{"region":"old"}' })

            assert.strictEqual(await pending, '{"region":"new"}')
            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })

        it('should not return a configuration that resolves after clear', async () => {
            const pending = manager.getCachedConfiguration('Hook1')

            manager.clear()
            resolveOld({ configuration: '{"region":"old"}' })

            assert.strictEqual(await pending, '{"region":"new"}')
            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })

        it('should not surface an error that arrives after clear', async () => {
            const pending = manager.getCachedConfiguration('Hook1')

            manager.clear()
            rejectOld(new Error('The security token included in the request is expired'))

            assert.strictEqual(await pending, '{"region":"new"}')
            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })

        it('should share the new request with reads made after clear', async () => {
            const stale = manager.getCachedConfiguration('Hook1')

            manager.clear()
            const fresh = manager.getCachedConfiguration('Hook1')
            resolveOld({ configuration: '{"region":"old"}' })

            assert.deepStrictEqual(await Promise.all([stale, fresh]), ['{"region":"new"}', '{"region":"new"}'])
            assert.strictEqual(mockClient.sendRequest.callCount, 2)
        })
    })
})
