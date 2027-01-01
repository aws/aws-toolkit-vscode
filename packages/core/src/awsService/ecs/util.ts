/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import globals from '../../shared/extensionGlobals'

import * as nls from 'vscode-nls'
const localize = nls.loadMessageBundle()

import { asEnvironmentVariables } from '../../auth/credentials/utils'
import { fromString } from '../../auth/providers/credentials'
import { defaultDnsSuffix } from '../../shared/regions/regionProvider'
import { EcsClient } from '../../shared/clients/ecsClient'
import { IamClient } from '../../shared/clients/iam'
import { ToolkitError } from '../../shared/errors'
import { isCloud9 } from '../../shared/extensionUtilities'
import { getOrInstallCli } from '../../shared/utilities/cliUtils'
import { ExecuteCommandResponse, TaskDefinition } from '@aws-sdk/client-ecs'
import { getLogger } from '../../shared/logger/logger'
import { SSMClient, TerminateSessionCommand } from '@aws-sdk/client-ssm'
import { fromExtensionManifest } from '../../shared/settings'
import { ecsTaskPermissionsUrl } from '../../shared/constants'

interface EcsTaskIdentifer {
    readonly task: string
    readonly cluster: string
    readonly container: string
}

/**
 * See also: https://github.com/aws-containers/amazon-ecs-exec-checker
 */
export async function checkPermissionsForSsm(
    client: IamClient,
    task: Pick<TaskDefinition, 'taskRoleArn'>
): Promise<void | never> {
    if (!task.taskRoleArn) {
        throw new ToolkitError('Containers must have a task role ARN', {
            code: 'NoTaskRoleArn',
            documentationUri: ecsTaskPermissionsUrl,
        })
    }

    // https://github.com/aws-containers/amazon-ecs-exec-checker/blob/b1d163bd95c5b6f915e2bb3ad810e6f2aecae985/check-ecs-exec.sh#L536-L539
    const deniedActions = await client.getDeniedActions({
        PolicySourceArn: task.taskRoleArn,
        ActionNames: [
            'ssmmessages:CreateControlChannel',
            'ssmmessages:CreateDataChannel',
            'ssmmessages:OpenControlChannel',
            'ssmmessages:OpenDataChannel',
        ],
    })

    if (deniedActions.length !== 0) {
        const deniedMsg = deniedActions.map((o) => o.EvalActionName).join(', ')
        const message = localize(
            'AWS.command.ecs.runCommandInContainer.missingPermissions',
            'Insufficient permissions to execute command, ensure the [task role is configured]({0}). Task role {1} is not authorized to perform: {2}',
            ecsTaskPermissionsUrl.toString(),
            task.taskRoleArn,
            deniedMsg
        )

        throw new ToolkitError(message, {
            code: 'MissingPermissions',
            documentationUri: ecsTaskPermissionsUrl,
            details: { deniedActions: deniedActions.map((a) => a.EvalActionName) },
        })
    }
}

export async function prepareCommand(client: EcsClient, command: string, taskRoleArn: string, task: EcsTaskIdentifer) {
    const ssmPlugin = await getOrInstallCli('session-manager-plugin', !isCloud9())

    let response: ExecuteCommandResponse
    try {
        response = await client.executeCommand({ ...task, command })
    } catch (execErr) {
        await checkPermissionsForSsm(new IamClient(globals.regionProvider.defaultRegionId), {
            taskRoleArn: taskRoleArn,
        }).catch((permErr) => {
            throw ToolkitError.chain(permErr, `${execErr}`)
        })

        throw execErr
    }

    const session = response.session!
    const clusterName = (response.clusterArn ?? task.cluster).split('/').pop()
    const taskId = (response.taskArn ?? task.task).split('/').pop()
    // describeTasks owns the container runtime id. A miss or failure still starts
    // the session; the plugin target then omits the runtime id.
    let runtimeId: string | undefined
    try {
        const described = await client.describeTasks(task.cluster, [task.task])
        for (const describedTask of described) {
            const containerRuntimeId = describedTask.containers?.find(
                (container) => container.name === task.container
            )?.runtimeId
            if (containerRuntimeId) {
                runtimeId = containerRuntimeId
                break
            }
        }
    } catch (err) {
        getLogger().warn(`ecs: failed to describe task "${task.task}" for runtime ID: %s`, err)
    }
    const target = runtimeId ? `ecs:${clusterName}_${taskId}_${runtimeId}` : `ecs:${clusterName}_${taskId}`
    const endpointUrl = globals.awsContext.getCredentialEndpointUrl()
    const endpoint =
        endpointUrl ??
        `https://ecs.${client.regionCode}.${globals.regionProvider.getDnsSuffixForRegion(client.regionCode) ?? defaultDnsSuffix}`
    const creds = await globals.awsContext.getCredentials()
    let env: Record<string, string | null | undefined> | undefined
    let profile = ''
    if (creds) {
        env = {
            ...asEnvironmentVariables(creds, endpointUrl),
            AWS_PROFILE: null,
            AWS_SESSION_TOKEN: creds.sessionToken ?? null,
            AWS_SECURITY_TOKEN: creds.sessionToken ?? null,
        }
    } else {
        const id = globals.awsContext.getCredentialProfileName()
        if (id?.startsWith('profile:')) {
            profile = fromString(id).credentialTypeId
        }
    }
    const args = [
        JSON.stringify(session),
        client.regionCode,
        'StartSession',
        profile,
        JSON.stringify({ Target: target }),
        endpoint,
    ]

    async function terminateSession() {
        const sessionId = session.sessionId!
        const ssm = globals.sdkClientBuilderV3.createAwsService({
            serviceClient: SSMClient,
            clientOptions: { region: client.regionCode },
        })
        ssm.send(new TerminateSessionCommand({ SessionId: sessionId })).catch((err) => {
            getLogger().warn(`ecs: failed to terminate session "${sessionId}": %s`, err)
        })
    }

    return { path: ssmPlugin, args, env, dispose: () => void terminateSession() }
}

export class EcsSettings extends fromExtensionManifest('aws.ecs', { openTerminalCommand: String }) {}
