/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'assert'
import * as sinon from 'sinon'
import AWS = require('aws-sdk')
import globals from '../../../shared/extensionGlobals'
import * as cliUtils from '../../../shared/utilities/cliUtils'
import { DefaultEcsClient } from '../../../shared/clients/ecsClient'
import { stub } from '../../utilities/stubber'
import { checkPermissionsForSsm, prepareCommand } from '../../../awsService/ecs/util'
import { IamClient } from '../../../shared/clients/iam'

describe('checkPermissionsForSsm', function () {
    const getClient = () => stub(IamClient, { regionCode: '' })

    it('rejects task definitions without a role', async function () {
        await assert.rejects(() => checkPermissionsForSsm(getClient(), {}), /must have a task role/i)
    })

    it('rejects roles if any permissions are rejected', async function () {
        const client = getClient()
        client.getDeniedActions.resolves([{ EvalActionName: 'foo', EvalDecision: 'explicitDeny' }])
        await assert.rejects(() => checkPermissionsForSsm(client, { taskRoleArn: 'bar' }), /insufficient permissions/i)
    })

    it('returns successfully if no permissions are rejected', async function () {
        const client = getClient()
        client.getDeniedActions.resolves([])
        await checkPermissionsForSsm(client, { taskRoleArn: 'bar' })
    })
})

describe('prepareCommand', function () {
    const task = { cluster: 'cluster', task: 'task', container: 'app' }
    const session = { sessionId: 'session' }

    afterEach(() => sinon.restore())

    for (const token of ['token', undefined]) {
        it(`passes a complete plugin invocation with ${token ? 'temporary' : 'long-lived'} credentials`, async function () {
            const client = stub(DefaultEcsClient, { regionCode: 'us-east-1' })
            client.executeCommand.resolves({ session, clusterArn: 'arn:aws:ecs:us-east-1:123:cluster/example' })
            client.describeTasks.resolves([{ containers: [{ name: task.container, runtimeId: 'runtime' }] }])
            sinon.stub(cliUtils, 'getOrInstallCli').resolves('plugin')
            sinon.stub(globals.awsContext, 'getCredentials').resolves(new AWS.Credentials('key', 'secret', token))
            const endpoint = token ? 'https://custom.example' : undefined
            sinon.stub(globals.awsContext, 'getCredentialEndpointUrl').returns(endpoint)
            const { args, env } = await prepareCommand(client, 'pwd', 'role', task)
            sinon.assert.calledOnceWithExactly(client.describeTasks, task.cluster, [task.task])
            assert.deepStrictEqual(args, [
                JSON.stringify(session),
                'us-east-1',
                'StartSession',
                '',
                '{"Target":"ecs:example_task_runtime"}',
                endpoint ?? 'https://ecs.us-east-1.amazonaws.com',
            ])
            assert.strictEqual(env?.AWS_PROFILE, null)
            assert.strictEqual(env?.AWS_ACCESS_KEY_ID, 'key')
            assert.strictEqual(env?.AWS_SECRET_ACCESS_KEY, 'secret')
            assert.strictEqual(env?.AWS_SESSION_TOKEN, token ?? null)
            assert.strictEqual(env?.AWS_SECURITY_TOKEN, token ?? null)
            assert.strictEqual(env?.AWS_ENDPOINT_URL, endpoint)
        })
    }

    it('falls back when describeTasks omits the runtime ID', async function () {
        const client = stub(DefaultEcsClient, { regionCode: 'us-east-1' })
        client.executeCommand.resolves({ session })
        client.describeTasks.resolves([{ containers: [{ name: 'other', runtimeId: 'other' }, { name: 'app' }] }])
        sinon.stub(cliUtils, 'getOrInstallCli').resolves('plugin')
        sinon.stub(globals.awsContext, 'getCredentials').resolves(undefined)
        sinon.stub(globals.awsContext, 'getCredentialProfileName').returns(undefined)
        sinon.stub(globals.awsContext, 'getCredentialEndpointUrl').returns(undefined)
        const { args } = await prepareCommand(client, 'pwd', 'role', task)
        sinon.assert.calledOnceWithExactly(client.describeTasks, task.cluster, [task.task])
        sinon.assert.calledOnce(client.executeCommand)
        assert.strictEqual(args[4], '{"Target":"ecs:cluster_task"}')
    })

    it('falls back when describeTasks fails', async function () {
        const client = stub(DefaultEcsClient, { regionCode: 'us-east-1' })
        client.executeCommand.resolves({ session })
        client.describeTasks.rejects(new Error('describe failed'))
        sinon.stub(cliUtils, 'getOrInstallCli').resolves('plugin')
        sinon.stub(globals.awsContext, 'getCredentials').resolves(undefined)
        sinon.stub(globals.awsContext, 'getCredentialProfileName').returns(undefined)
        sinon.stub(globals.awsContext, 'getCredentialEndpointUrl').returns(undefined)
        const { args } = await prepareCommand(client, 'pwd', 'role', task)
        sinon.assert.calledOnceWithExactly(client.describeTasks, task.cluster, [task.task])
        sinon.assert.calledOnce(client.executeCommand)
        assert.strictEqual(args[4], '{"Target":"ecs:cluster_task"}')
    })

    for (const [id, profile] of [
        ['profile:myprofile', 'myprofile'],
        ['sso:my-sso', ''],
    ]) {
        it(`handles unavailable credentials for ${id}`, async function () {
            const client = stub(DefaultEcsClient, { regionCode: 'cn-north-1' })
            client.executeCommand.resolves({ session })
            client.describeTasks.resolves([{ containers: [{ name: task.container, runtimeId: 'runtime' }] }])
            sinon.stub(cliUtils, 'getOrInstallCli').resolves('plugin')
            sinon.stub(globals.awsContext, 'getCredentials').resolves(undefined)
            sinon.stub(globals.awsContext, 'getCredentialProfileName').returns(id)
            sinon.stub(globals.awsContext, 'getCredentialEndpointUrl').returns(undefined)
            sinon.stub(globals.regionProvider, 'getDnsSuffixForRegion').returns('amazonaws.com.cn')
            const { args, env } = await prepareCommand(client, 'pwd', 'role', task)
            assert.deepStrictEqual(args.slice(3), [
                profile,
                '{"Target":"ecs:cluster_task_runtime"}',
                'https://ecs.cn-north-1.amazonaws.com.cn',
            ])
            assert.strictEqual(env, undefined)
        })
    }
})
