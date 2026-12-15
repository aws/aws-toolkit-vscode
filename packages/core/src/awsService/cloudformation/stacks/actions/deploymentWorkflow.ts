/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import { v4 as uuidv4 } from 'uuid'
import { StackActionPhase, StackActionState } from './stackActionRequestType'
import { LanguageClient } from 'vscode-languageclient/node'
import { showDeploymentStarted, showDeploymentSuccess, showDeploymentFailure, showErrorMessage } from '../../ui/message'
import { createDeploymentStatusBar, updateWorkflowStatus } from '../../ui/statusBar'
import { commands } from 'vscode'
import { deploy, describeDeploymentStatus, getDeploymentStatus } from './stackActionApi'
import { createDeploymentParams } from './stackActionUtil'
import { getLogger } from '../../../../shared/logger/logger'
import { extractErrorMessage, commandKey } from '../../utils'
import { StackViewCoordinator } from '../../ui/stackViewCoordinator'

export class Deployment {
    private readonly id: string
    private status: StackActionPhase | undefined
    private statusBarHandle?: { update(phase: StackActionPhase): void; release(): void }

    constructor(
        private readonly stackName: string,
        private readonly changeSetName: string,
        private readonly client: LanguageClient,
        private readonly coordinator: StackViewCoordinator
    ) {
        this.id = uuidv4()
    }

    async deploy() {
        await deploy(this.client, createDeploymentParams(this.id, this.stackName, this.changeSetName))
        showDeploymentStarted(this.stackName)

        await this.coordinator.setStack(this.stackName)
        await commands.executeCommand(commandKey('stack.events.focus'))

        this.statusBarHandle = createDeploymentStatusBar(this.stackName, 'Deployment', this.changeSetName)
        this.pollForProgress()
    }

    private async describeHookFailures() {
        try {
            const result = await describeDeploymentStatus(this.client, { id: this.id })
            return result.HookFailures
        } catch (error) {
            getLogger().warn(`Could not read hook results for stack ${this.stackName}: ${extractErrorMessage(error)}`)
            return undefined
        }
    }

    private pollForProgress() {
        const interval = setInterval(() => {
            getDeploymentStatus(this.client, { id: this.id })
                .then(async (deploymentResult) => {
                    if (deploymentResult.phase === this.status) {
                        return
                    }

                    this.status = deploymentResult.phase
                    if (this.statusBarHandle) {
                        updateWorkflowStatus(this.statusBarHandle, deploymentResult.phase)
                    }

                    switch (deploymentResult.phase) {
                        case StackActionPhase.DEPLOYMENT_IN_PROGRESS:
                            break
                        case StackActionPhase.DEPLOYMENT_COMPLETE:
                            if (deploymentResult.state === StackActionState.SUCCESSFUL) {
                                showDeploymentSuccess(this.stackName, await this.describeHookFailures())
                            } else {
                                const describeDeploymentStatusResult = await describeDeploymentStatus(this.client, {
                                    id: this.id,
                                })
                                showDeploymentFailure(
                                    this.stackName,
                                    describeDeploymentStatusResult.FailureReason ?? 'UNKNOWN',
                                    describeDeploymentStatusResult.HookFailures
                                )
                            }
                            void commands.executeCommand(commandKey('stacks.refresh'))
                            this.statusBarHandle?.release()
                            clearInterval(interval)
                            break
                        case StackActionPhase.DEPLOYMENT_FAILED:
                        case StackActionPhase.VALIDATION_FAILED: {
                            const describeDeplomentStatusResult = await describeDeploymentStatus(this.client, {
                                id: this.id,
                            })
                            showDeploymentFailure(
                                this.stackName,
                                describeDeplomentStatusResult.FailureReason ?? 'UNKNOWN',
                                describeDeplomentStatusResult.HookFailures
                            )
                            void commands.executeCommand(commandKey('stacks.refresh'))
                            this.statusBarHandle?.release()
                            clearInterval(interval)
                            break
                        }
                    }
                })
                .catch(async (error) => {
                    getLogger().error(`Error polling for deployment status: ${error}`)
                    showErrorMessage(`Error polling for deployment status: ${extractErrorMessage(error)}`)
                    void commands.executeCommand(commandKey('stacks.refresh'))
                    this.statusBarHandle?.release()
                    clearInterval(interval)
                })
        }, 1000)
    }
}
