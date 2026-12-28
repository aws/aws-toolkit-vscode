/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import * as sinon from 'sinon'
import * as jose from 'jose'
import { AwsCredentialsService, encryptionKey } from '../../../../awsService/cloudformation/auth/credentials'
import globals from '../../../../shared/extensionGlobals'

describe('AwsCredentialsService', function () {
    let sandbox: sinon.SinonSandbox
    let mockStacksManager: any
    let mockResourcesManager: any
    let mockRegionManager: any
    let mockHooksManager: any
    let mockClient: any
    let credentialsService: AwsCredentialsService

    beforeEach(function () {
        sandbox = sinon.createSandbox()
        mockStacksManager = { reload: sandbox.stub(), hasMore: sandbox.stub().returns(false), clear: sandbox.stub() }
        mockResourcesManager = { reload: sandbox.stub() }
        mockHooksManager = { clear: sandbox.stub() }
        mockClient = { sendRequest: sandbox.stub() }

        const mockRegionManager = { getSelectedRegion: () => 'us-east-1' } as any

        credentialsService = new AwsCredentialsService(
            mockStacksManager,
            mockResourcesManager,
            mockRegionManager,
            mockHooksManager
        )
    })

    afterEach(function () {
        sandbox.restore()
    })

    describe('createEncryptedCredentialsRequest', function () {
        beforeEach(function () {
            credentialsService = new AwsCredentialsService(
                mockStacksManager,
                mockResourcesManager,
                mockRegionManager,
                mockHooksManager
            )
        })

        it('should create encrypted request with correct structure', async function () {
            const mockCredentials = {
                accessKeyId: 'test-key',
                secretAccessKey: 'test-secret',
                sessionToken: 'test-token',
                expiration: new Date(),
            }

            const result = await (credentialsService as any).createEncryptedCredentialsRequest(mockCredentials)

            assert.strictEqual(typeof result.data, 'string')
            assert.strictEqual(result.encrypted, true)
        })

        it('should encrypt credentials that can be decrypted', async function () {
            const mockCredentials = {
                accessKeyId: 'test-key',
                secretAccessKey: 'test-secret',
                sessionToken: 'test-token',
                expiration: new Date(),
            }

            const encryptedRequest = await (credentialsService as any).createEncryptedCredentialsRequest(
                mockCredentials
            )

            // Verify we can decrypt it back
            const decrypted = await jose.compactDecrypt(encryptedRequest.data, encryptionKey)
            const decryptedData = JSON.parse(new TextDecoder().decode(decrypted.plaintext))

            // Compare with expected serialized format (Date becomes string in JSON)
            const expectedCredentials = {
                ...mockCredentials,
                expiration: mockCredentials.expiration.toISOString(),
            }
            assert.deepStrictEqual(decryptedData.data, expectedCredentials)
        })
    })

    describe('initialize', function () {
        it('should accept language client', async function () {
            credentialsService = new AwsCredentialsService(
                mockStacksManager,
                mockResourcesManager,
                mockRegionManager,
                mockHooksManager
            )
            await credentialsService.initialize(mockClient)
            // Test passes if no error thrown
            assert(true)
        })

        it('should clear stacks', async function () {
            credentialsService = new AwsCredentialsService(
                mockStacksManager,
                mockResourcesManager,
                mockRegionManager,
                mockHooksManager
            )
            await credentialsService.initialize(mockClient)
            assert(mockStacksManager.clear.calledOnce)
        })

        it('should clear hooks', async function () {
            credentialsService = new AwsCredentialsService(
                mockStacksManager,
                mockResourcesManager,
                mockRegionManager,
                mockHooksManager
            )
            await credentialsService.initialize(mockClient)
            assert(mockHooksManager.clear.calledOnce)
        })
    })

    describe('when the credentials update fails', function () {
        beforeEach(function () {
            sandbox.stub(globals.awsContext, 'getCredentials').resolves({
                accessKeyId: 'test-key',
                secretAccessKey: 'test-secret',
                sessionToken: 'test-token',
            } as any)
            sandbox.stub(globals.awsContext, 'getCredentialProfileName').returns('profile:test')
            mockClient.sendRequest.rejects(new Error('The security token included in the request is expired'))
            mockResourcesManager.reload.resetHistory()
        })

        it('should still clear stacks, hooks and resources', async function () {
            await assert.rejects(credentialsService.initialize(mockClient), /security token/)

            assert(mockStacksManager.clear.calledOnce)
            assert(mockHooksManager.clear.calledOnce)
            assert(mockResourcesManager.reload.calledOnce)
        })

        it('should clear hooks on a Region change', async function () {
            await assert.rejects(credentialsService.initialize(mockClient), /security token/)
            mockHooksManager.clear.resetHistory()

            await assert.rejects(credentialsService.updateRegion(), /security token/)

            assert(mockHooksManager.clear.calledOnce)
        })
    })
})
