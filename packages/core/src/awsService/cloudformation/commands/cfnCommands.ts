/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */

import {
    commands,
    env,
    Uri,
    window,
    workspace,
    Range,
    Selection,
    TextEditorRevealType,
    ProgressLocation,
    Disposable,
} from 'vscode'
import { commandKey, extractErrorMessage, findParameterDescriptionPosition, isStackInTransientState } from '../utils'
import { handleLspError } from '../utils/onlineErrorHandler'
import { LanguageClient } from 'vscode-languageclient/node'
import { Command } from 'vscode-languageclient/node'
import * as yaml from 'js-yaml'

import { Deployment } from '../stacks/actions/deploymentWorkflow'
import { Parameter, Capability, OnStackFailure, Stack, StackStatus } from '@aws-sdk/client-cloudformation'
import {
    getParameterValues,
    getStackName,
    getTemplatePath,
    confirmCapabilities,
    shouldImportResources,
    getResourcesToImport,
    getEnvironmentName,
    chooseOptionalFlagSuggestion as chooseOptionalFlagMode,
    getTags,
    getOnStackFailure,
    getIncludeNestedStacks,
    getImportExistingResources,
    getDeploymentMode,
    shouldUploadToS3,
    getS3Bucket,
    getS3Key,
    shouldSaveFlagsToFile,
    getFilePath,
} from '../ui/inputBox'
import { DiffWebviewProvider } from '../ui/diffWebviewProvider'
import { changeSetHooksToValidationDetails } from '../hooks/changeSetHooks'
import { showErrorMessage } from '../ui/message'
import { getLastValidation, setLastValidation, Validation } from '../stacks/actions/validationWorkflow'
import {
    getParameters,
    getCapabilities,
    getTemplateResources,
    getTemplateArtifacts,
    describeChangeSet,
} from '../stacks/actions/stackActionApi'
import {
    ChangeSetOptionalFlags,
    OptionalFlagMode,
    TemplateParameter,
    ResourceToImport,
    ChangeSetReference,
    DeploymentMode,
} from '../stacks/actions/stackActionRequestType'
import { ResourceNode } from '../explorer/nodes/resourceNode'
import { ResourcesManager } from '../resources/resourcesManager'
import { RelatedResourcesManager } from '../relatedResources/relatedResourcesManager'
import { DocumentManager } from '../documents/documentManager'
import { CfnEnvironmentManager } from '../cfn-init/cfnEnvironmentManager'

import { StackOverviewWebviewProvider } from '../ui/stackOverviewWebviewProvider'
import { StackOutputsWebviewProvider } from '../ui/stackOutputsWebviewProvider'
import { StackResourcesWebviewProvider } from '../ui/stackResourcesWebviewProvider'
import { StackViewCoordinator } from '../ui/stackViewCoordinator'
import { ResourceContextValue } from '../explorer/contextValue'
import { getLogger } from '../../../shared/logger/logger'
import { CloudFormationExplorer } from '../explorer/explorer'
import { StacksNode } from '../explorer/nodes/stacksNode'
import { StackNode } from '../explorer/nodes/stackNode'
import { ResourcesNode } from '../explorer/nodes/resourcesNode'
import { ResourceTypeNode } from '../explorer/nodes/resourceTypeNode'
import { StackChangeSetsNode } from '../explorer/nodes/stackChangeSetsNode'
import { CfnInitCliCaller } from '../cfn-init/cfnInitCliCaller'
import { CfnInitUiInterface } from '../cfn-init/cfnInitUiInterface'
import { ChangeSetDeletion } from '../stacks/actions/changeSetDeletionWorkflow'
import { fs } from '../../../shared/fs/fs'
import { convertParametersToRecord, convertTagsToRecord, getEnvironmentDir } from '../cfn-init/utils'
import { DescribeStackRequest } from '../stacks/actions/stackActionProtocol'
import { ResourceIdentifierDocumentationUrl } from '../artifacts/awsDocumentationLinks'
import { CfnEnvironmentFileSelectorItem } from '../cfn-init/cfnProjectTypes'

export function deployTemplateFromStacksMenuCommand() {
    return commands.registerCommand(commandKey('api.deployTemplateFromStacksMenu'), async () => {
        return commands.executeCommand(commandKey('api.deployTemplate'))
    })
}

export function executeChangeSetCommand(client: LanguageClient, coordinator: StackViewCoordinator) {
    return commands.registerCommand(
        commandKey('api.executeChangeSet'),
        async (stackName: string, changeSetName: string) => {
            try {
                const deployment = new Deployment(stackName, changeSetName, client, coordinator)

                await deployment.deploy()
            } catch (error) {
                await handleLspError(error, 'Error executing change set')
            }
        }
    )
}

export function deleteChangeSetCommand(client: LanguageClient) {
    return commands.registerCommand(commandKey('stacks.deleteChangeSet'), async (params: ChangeSetReference) => {
        try {
            const changeSetDeletion = new ChangeSetDeletion(params.stackName, params.changeSetName, client)

            await changeSetDeletion.delete()
        } catch (error) {
            await handleLspError(error, 'Error deleting change set')
        }
    })
}

export function viewChangeSetCommand(client: LanguageClient, diffProvider: DiffWebviewProvider) {
    return commands.registerCommand(commandKey('stacks.viewChangeSet'), async (params: ChangeSetReference) => {
        try {
            const describeChangeSetResult = await describeChangeSet(client, {
                changeSetName: params.changeSetName,
                stackName: params.stackName,
            })

            void diffProvider.updateData(
                params.stackName,
                describeChangeSetResult.changes,
                params.changeSetName,
                true,
                changeSetHooksToValidationDetails(describeChangeSetResult.hooks),
                describeChangeSetResult.deploymentMode,
                describeChangeSetResult.status
            )
            void commands.executeCommand(commandKey('diff.focus'))
        } catch (error) {
            await handleLspError(error, 'Error viewing change set')
        }
    })
}

export function deployTemplateCommand(
    client: LanguageClient,
    diffProvider: DiffWebviewProvider,
    documentManager: DocumentManager,
    environmentManager: CfnEnvironmentManager
) {
    return commands.registerCommand(commandKey('api.deployTemplate'), async (changeSetParams?: string | StackNode) => {
        try {
            const result = await changeSetSteps(
                client,
                documentManager,
                environmentManager,
                false,
                typeof changeSetParams === 'string' ? changeSetParams : undefined,
                typeof changeSetParams === 'object' ? changeSetParams?.stack.StackName : undefined
            )
            if (!result) {
                return
            }

            const validation = new Validation(
                result.templateUri,
                result.stackName,
                client,
                diffProvider,
                result.parameters,
                result.capabilities,
                result.resourcesToImport,
                true, // Confirm deployment following successful validation
                result.optionalFlags,
                result.s3Bucket,
                result.s3Key
            )

            setLastValidation(validation)

            await validation.validate()
        } catch (error) {
            await handleLspError(error, 'Error deploying template')
        }
    })
}

async function promptForResourceImport(client: LanguageClient, templateUri: string) {
    const importMode = await shouldImportResources()
    let resourcesToImport
    if (importMode) {
        const templateResources = await getTemplateResources(client, templateUri)
        if (!templateResources || templateResources.length === 0) {
            showErrorMessage('No resources found in template to import')
            return
        }

        resourcesToImport = await getResourcesToImport(templateResources)
        if (!resourcesToImport || resourcesToImport.length === 0) {
            return
        }
    }
    return resourcesToImport
}

type OptionalFlagSelection = ChangeSetOptionalFlags & {
    shouldSaveOptions?: boolean
}

function isRevertDriftEligible(
    stackDetails: Stack | undefined,
    importExistingResources: boolean | undefined,
    includeNestedStacks: boolean | undefined,
    onStackFailure: OnStackFailure | undefined
): boolean {
    const isCreate = !stackDetails || stackDetails.StackStatus === StackStatus.REVIEW_IN_PROGRESS
    const hasDisableRollback = onStackFailure === OnStackFailure.DO_NOTHING

    return !isCreate && !importExistingResources && !includeNestedStacks && !hasDisableRollback
}

export async function promptForOptionalFlags(
    fileFlags?: ChangeSetOptionalFlags,
    stackDetails?: Stack
): Promise<OptionalFlagSelection | undefined> {
    if (fileFlags && Object.values(fileFlags).every((v) => v !== undefined)) {
        return {
            ...fileFlags,
            shouldSaveOptions: false,
        }
    }

    let optionalFlags: OptionalFlagSelection | undefined

    const optionSelection = await chooseOptionalFlagMode()

    switch (optionSelection) {
        case OptionalFlagMode.Skip:
            optionalFlags = {
                onStackFailure: fileFlags?.onStackFailure,
                includeNestedStacks: fileFlags?.includeNestedStacks,
                tags: fileFlags?.tags,
                importExistingResources: fileFlags?.importExistingResources,
                // default to REVERT_DRIFT if possible because it's generally useful
                deploymentMode:
                    fileFlags?.deploymentMode ??
                    (isRevertDriftEligible(
                        stackDetails,
                        fileFlags?.importExistingResources,
                        fileFlags?.includeNestedStacks,
                        fileFlags?.onStackFailure
                    )
                        ? DeploymentMode.REVERT_DRIFT
                        : undefined),
                shouldSaveOptions: false,
            }

            break
        case OptionalFlagMode.Input: {
            // Only available for UPDATE stack and is incompatible with the other options
            const deploymentMode =
                fileFlags?.deploymentMode ??
                (isRevertDriftEligible(stackDetails, undefined, undefined, undefined)
                    ? await getDeploymentMode()
                    : undefined)

            let onStackFailure: OnStackFailure | undefined
            let includeNestedStacks: boolean | undefined
            let importExistingResources: boolean | undefined

            if (deploymentMode !== DeploymentMode.REVERT_DRIFT) {
                onStackFailure = fileFlags?.onStackFailure ?? (await getOnStackFailure(stackDetails))
                includeNestedStacks = fileFlags?.includeNestedStacks ?? (await getIncludeNestedStacks())
                importExistingResources = fileFlags?.importExistingResources ?? (await getImportExistingResources())
            }

            optionalFlags = {
                onStackFailure,
                includeNestedStacks,
                tags: fileFlags?.tags ?? (await getTags(stackDetails?.Tags)),
                importExistingResources,
                deploymentMode,
            }

            if (!fileFlags && Object.values(optionalFlags).some((val) => val !== undefined)) {
                optionalFlags.shouldSaveOptions = true
            }

            break
        }
        case OptionalFlagMode.DevFriendly:
            optionalFlags = {
                onStackFailure: OnStackFailure.DO_NOTHING,
                includeNestedStacks: true,
                tags: fileFlags?.tags ?? (await getTags(stackDetails?.Tags)),
                importExistingResources: true,
                deploymentMode: undefined,
            }

            if (!fileFlags && optionalFlags.tags) {
                optionalFlags.shouldSaveOptions = true
            }

            break
        default:
            optionalFlags = undefined
    }

    return optionalFlags
}

export async function promptToSaveToFile(
    environmentDir: string,
    optionalFlags?: ChangeSetOptionalFlags,
    parameters?: Parameter[]
): Promise<void> {
    const shouldSave = await shouldSaveFlagsToFile()

    if (!shouldSave) {
        return
    }

    const filePath = await getFilePath(environmentDir)

    if (!filePath) {
        return
    }

    const data = {
        parameters: parameters ? convertParametersToRecord(parameters) : undefined,
        tags: optionalFlags?.tags ? convertTagsToRecord(optionalFlags?.tags) : undefined,
        'on-stack-failure': optionalFlags?.onStackFailure,
        'include-nested-stacks': optionalFlags?.includeNestedStacks,
        'import-existing-resources': optionalFlags?.importExistingResources,
        'deployment-mode': optionalFlags?.deploymentMode,
    }

    // Determine file type and format accordingly
    const isJsonFile = filePath.endsWith('.json')
    const config = workspace.getConfiguration('editor')
    const tabSize = config.get<number>('tabSize', 2)
    const insertSpaces = config.get<boolean>('insertSpaces', true)
    let content: string

    try {
        if (isJsonFile) {
            // JSON allows both tabs and spaces - respect user preference
            const indent = insertSpaces ? tabSize : '\t'
            content = JSON.stringify(data, undefined, indent)
        } else {
            // YAML spec requires spaces for indentation - always use spaces
            content = yaml.dump(data, { indent: tabSize, noRefs: true, sortKeys: true })
        }
    } catch (error) {
        showErrorMessage(`Failed to format deployment options: ${extractErrorMessage(error)}`)
        return
    }

    try {
        await fs.writeFile(filePath, content)
        void window.showInformationMessage(`options saved to: ${filePath}`)
    } catch (error) {
        showErrorMessage(`Failed to save deployment options file: ${extractErrorMessage(error)}`)
    }
}

async function validateArtifactPaths(client: LanguageClient, templateUri: string): Promise<boolean | undefined> {
    try {
        const artifactsResult = await getTemplateArtifacts(client, templateUri)
        if (artifactsResult.artifacts.length === 0) {
            return false
        }

        for (const artifact of artifactsResult.artifacts) {
            const artifactPath = artifact.filePath.startsWith('/')
                ? artifact.filePath
                : Uri.joinPath(Uri.parse(templateUri), '..', artifact.filePath).fsPath

            if (!(await fs.exists(artifactPath))) {
                showErrorMessage(`Artifact path does not exist: ${artifact.filePath}`)
                return undefined
            }
        }
        return true
    } catch (error) {
        getLogger().warn(`Failed to check for artifacts: ${error}`)
        return false
    }
}

type UserInputtedTemplateParameters = {
    templateUri: string
    stackName: string
    parameters: Parameter[] | undefined
    capabilities: Capability[]
    resourcesToImport: ResourceToImport[] | undefined
    optionalFlags: ChangeSetOptionalFlags | undefined
    s3Bucket?: string
    s3Key?: string
}

async function promptForS3Key(templateUri: string): Promise<string | undefined> {
    const fileName = templateUri.split('/').pop()
    const timestamp = Date.now()
    const defaultKey = fileName
        ? `${fileName.split('.')[0]}-${timestamp}.${fileName.split('.').pop()}`
        : `template-${timestamp}.yaml`
    return getS3Key(defaultKey)
}

async function changeSetSteps(
    client: LanguageClient,
    documentManager: DocumentManager,
    environmentManager: CfnEnvironmentManager,
    isValidation: boolean,
    templateUri: string | undefined,
    stackName: string | undefined
): Promise<UserInputtedTemplateParameters | undefined> {
    try {
        await environmentManager.refreshSelectedEnvironment()
    } catch (error) {
        getLogger().warn(`Failed to refresh selected environment: ${extractErrorMessage(error)}`)
    }

    templateUri ??= await getTemplatePath(documentManager)
    if (!templateUri) {
        return
    }

    await ensureFileIsOpen(templateUri)

    // Check for artifacts first
    const hasArtifacts = await validateArtifactPaths(client, templateUri)
    if (hasArtifacts === undefined) {
        return // Error occurred during validation
    }

    // Ask user if they want to upload to S3
    let s3Bucket: string | undefined
    let s3Key: string | undefined
    const templateExceedsSizeLimit = documentManager.requiresS3Upload(templateUri)

    if (templateExceedsSizeLimit || hasArtifacts) {
        const reason = templateExceedsSizeLimit
            ? 'S3 bucket is required because template exceeds the 51,200 byte CloudFormation limit'
            : 'S3 bucket is required because template contains artifacts that need to be uploaded to S3'
        s3Bucket = await getS3Bucket(reason)
        if (!s3Bucket) {
            return
        }

        if (templateExceedsSizeLimit) {
            s3Key = await promptForS3Key(templateUri)
            if (!s3Key) {
                return
            }
        }
    } else {
        const uploadChoice = await shouldUploadToS3()
        if (uploadChoice === undefined) {
            return // User chose to configure settings, exit command
        }
        if (uploadChoice) {
            s3Bucket = await getS3Bucket()
            if (!s3Bucket) {
                return
            }

            s3Key = await promptForS3Key(templateUri)
            if (!s3Key) {
                return
            }
        }
    }

    if (!stackName) {
        if (isValidation) {
            stackName = await getStackName(getLastValidation()?.stackName)
        } else {
            stackName = await getStackName()
        }
        // User cancelled
        if (!stackName) {
            return
        }
    }

    const stackDetails = await getStackDetails(client, stackName)

    const resourcesToImport = await promptForResourceImport(client, templateUri)

    const paramDefinition = await getTemplateParameters(client, templateUri)
    let parameters: Parameter[] | undefined

    let environmentFile: CfnEnvironmentFileSelectorItem | undefined

    try {
        environmentFile = await environmentManager.selectEnvironmentFile(templateUri, paramDefinition)
    } catch (error) {
        getLogger().warn(`Failed to select environment file: ${extractErrorMessage(error)}`)
    }

    if (paramDefinition.length > 0) {
        parameters = environmentFile?.compatibleParameters

        // Prompt for any remaining parameters not provided by file
        const providedParamNames = parameters?.map((p) => p.ParameterKey) ?? []
        const remainingParams = paramDefinition.filter((p) => !providedParamNames.includes(p.name))

        if (remainingParams.length > 0) {
            let prefilledParams: Parameter[] | undefined

            if (stackDetails) {
                prefilledParams = stackDetails.Parameters
            } else if (isValidation) {
                prefilledParams = getLastValidation()?.parameters
            }

            const additionalParams = await getParameterValues(remainingParams, prefilledParams)

            if (!additionalParams) {
                return
            }

            parameters = [...(parameters ?? []), ...additionalParams]
        }
    }
    if (paramDefinition.length > 0 && !parameters) {
        return
    }

    const optionalFlags = await promptForOptionalFlags(environmentFile?.optionalFlags, stackDetails)
    const shouldSaveParameters = parameters && parameters.length > 0 && !environmentFile

    let selectedEnvironment: string | undefined

    try {
        selectedEnvironment = environmentManager.getSelectedEnvironmentName()
    } catch (error) {
        getLogger().warn(`Failed to get selected environment: ${extractErrorMessage(error)}`)
    }

    if (selectedEnvironment && (shouldSaveParameters || optionalFlags?.shouldSaveOptions)) {
        await promptToSaveToFile(await getEnvironmentDir(selectedEnvironment), optionalFlags, parameters)
    }

    const capabilitiesResult = await getCapabilities(client, templateUri)
    const capabilities = await confirmCapabilities(capabilitiesResult.capabilities)
    if (capabilities === undefined) {
        return
    } // User cancelled
    return { templateUri, stackName, parameters, capabilities, resourcesToImport, optionalFlags, s3Bucket, s3Key }
}

export function rerunValidateAndDeployCommand() {
    return commands.registerCommand(commandKey('api.rerunValidateAndDeploy'), async () => {
        try {
            const lastValidation = getLastValidation()
            if (!lastValidation) {
                showErrorMessage('No previous validation to rerun')
                return
            }
            await lastValidation.validate()
        } catch (error) {
            await handleLspError(error, 'Error rerunning validation')
        }
    })
}

async function ensureFileIsOpen(templateUri: string): Promise<void> {
    const uri = Uri.parse(templateUri)
    const openEditors = window.visibleTextEditors
    const isFileOpen = openEditors.some((editor) => editor.document.uri.toString() === uri.toString())

    if (!isFileOpen) {
        try {
            const document = await workspace.openTextDocument(uri)
            await window.showTextDocument(document)
        } catch (error) {
            getLogger().warn(`Could not open file: ${error}`)
            throw error
        }
    }
}

async function getStackDetails(client: LanguageClient, stackName: string) {
    let stackDetails: Stack | undefined

    try {
        stackDetails = (
            await client.sendRequest(DescribeStackRequest, {
                stackName: stackName,
            })
        ).stack
    } catch (error) {
        const errorMessage = extractErrorMessage(error)

        if (!errorMessage.toLowerCase().includes('does not exist')) {
            showErrorMessage(`Encountered error while extracting stack details: ${errorMessage}`)
        }
    }

    return stackDetails
}

async function getTemplateParameters(client: LanguageClient, templateUri: string): Promise<TemplateParameter[]> {
    try {
        const result = await getParameters(client, templateUri)
        return result.parameters
    } catch (error) {
        showErrorMessage(`Error getting template parameters: ${error instanceof Error ? error.message : String(error)}`)
        return []
    }
}

export function addResourceTypesCommand(resourcesManager: ResourcesManager) {
    return commands.registerCommand(
        commandKey('api.addResourceTypes'),
        async () => await resourcesManager.selectResourceTypes()
    )
}

export function removeResourceTypeCommand(resourcesManager: ResourcesManager) {
    return commands.registerCommand(
        commandKey('removeResourceType'),
        async (node: ResourceTypeNode) => await resourcesManager.removeResourceType(node.typeName)
    )
}

export function importResourceStateCommand(resourcesManager: ResourcesManager) {
    return commands.registerCommand(
        commandKey('api.importResourceState'),
        async (node?: ResourceNode, selectedNodes?: ResourceNode[]) => {
            try {
                const nodes = selectedNodes ?? (node ? [node] : [])
                const resourceNodes = nodes.filter((n) => n.contextValue === ResourceContextValue)
                await resourcesManager.importResourceStates(resourceNodes)
            } catch (error) {
                await handleLspError(error, 'Error importing resource state')
            }
        }
    )
}

export function cloneResourceStateCommand(resourcesManager: ResourcesManager) {
    return commands.registerCommand(
        commandKey('api.cloneResourceState'),
        async (node?: ResourceNode, selectedNodes?: ResourceNode[]) => {
            try {
                const nodes = selectedNodes ?? (node ? [node] : [])
                const resourceNodes = nodes.filter((n) => n.contextValue === ResourceContextValue)
                await resourcesManager.cloneResourceStates(resourceNodes)
            } catch (error) {
                await handleLspError(error, 'Error cloning resource state')
            }
        }
    )
}

export const RefreshResourceListCommand: Command = {
    title: 'Refresh Resource List',
    command: commandKey('api.refreshResourceList'),
    arguments: [],
}

export function copyResourceIdentifierCommand() {
    return commands.registerCommand(commandKey('api.copyResourceIdentifier'), async (resourceNode?: ResourceNode) => {
        if (resourceNode?.resourceIdentifier) {
            await env.clipboard.writeText(resourceNode.resourceIdentifier)
            window.setStatusBarMessage(`Resource identifier copied to clipboard`, 3000)
        }
    })
}

export function refreshAllResourcesCommand(resourcesManager: ResourcesManager) {
    return commands.registerCommand(commandKey('api.refreshAllResources'), async () => {
        try {
            await resourcesManager.refreshAllResources()
        } catch (error) {
            await handleLspError(error, 'Error refreshing resources')
        }
    })
}

export function refreshResourceListCommand(resourcesManager: ResourcesManager, explorer: CloudFormationExplorer) {
    return commands.registerCommand(RefreshResourceListCommand.command, async (resourceTypeNode?: ResourceTypeNode) => {
        if (!resourceTypeNode) {
            const children = await explorer.getChildren()
            const resourcesNode = children.find((child) => child instanceof ResourcesNode) as ResourcesNode | undefined
            if (!resourcesNode) {
                return
            }

            const resourceTypeNodes = (await resourcesNode.getChildren()) as ResourceTypeNode[]
            if (resourceTypeNodes.length === 0) {
                void window.showInformationMessage('No resource types selected')
                return
            }

            const selected = await window.showQuickPick(
                resourceTypeNodes.map((n) => ({ label: n.typeName, node: n })),
                { placeHolder: 'Select resource type to refresh' }
            )

            if (!selected) {
                return
            }

            resourceTypeNode = selected.node
        }

        try {
            await resourcesManager.refreshResourceList(resourceTypeNode.typeName)
        } catch (error) {
            await handleLspError(error, 'Error refreshing resource list')
        }
    })
}

export function focusDiffCommand() {
    return commands.registerCommand(commandKey('diff.focus'), () => {
        void commands.executeCommand('workbench.view.extension.cfn-diff')
    })
}

export function getStackManagementInfoCommand(resourcesManager: ResourcesManager) {
    return commands.registerCommand(commandKey('api.getStackManagementInfo'), async (resourceNode?: ResourceNode) => {
        try {
            await resourcesManager.getStackManagementInfo(resourceNode)
        } catch (error) {
            await handleLspError(error, 'Error getting stack management info')
        }
    })
}

export function extractToParameterPositionCursorCommand(client: LanguageClient) {
    return commands.registerCommand(
        'aws.cloudformation.extractToParameter.positionCursor',
        async (
            documentUri: string,
            parameterName: string,
            documentType: string,
            trackingCommand?: string,
            actionType?: string
        ) => {
            try {
                // Track code action acceptance on the server if tracking parameters provided
                if (trackingCommand && actionType) {
                    await client.sendRequest('workspace/executeCommand', {
                        command: trackingCommand,
                        arguments: [actionType],
                    })
                }

                const uri = Uri.parse(documentUri)
                const document = await workspace.openTextDocument(uri)
                const editor = await window.showTextDocument(document)

                const text = document.getText()
                const position = findParameterDescriptionPosition(text, parameterName, documentType)

                if (position) {
                    editor.selection = new Selection(position, position)
                    editor.revealRange(new Range(position, position), TextEditorRevealType.InCenter)
                }
            } catch (error) {
                getLogger().error(`Error positioning cursor in parameter description: ${error}`)
            }
        }
    )
}

export function loadMoreResourcesCommand(explorer: CloudFormationExplorer) {
    return commands.registerCommand(commandKey('api.loadMoreResources'), async (node?: ResourceTypeNode) => {
        if (!node) {
            const children = await explorer.getChildren()
            const resourcesNode = children.find((child) => child instanceof ResourcesNode) as ResourcesNode | undefined
            if (!resourcesNode) {
                return
            }

            const resourceTypeNodes = (await resourcesNode.getChildren()) as ResourceTypeNode[]
            const nodesWithMore = resourceTypeNodes.filter((n) => n.contextValue === 'resourceTypeWithMore')

            if (nodesWithMore.length === 0) {
                void window.showInformationMessage('No resource types have more resources to load')
                return
            }

            const selected = await window.showQuickPick(
                nodesWithMore.map((n) => ({ label: n.typeName, node: n })),
                { placeHolder: 'Select resource type to load more' }
            )

            if (!selected) {
                return
            }

            node = selected.node
        }

        try {
            await node.loadMoreResources()
            explorer.refresh(node)
        } catch (error) {
            await handleLspError(error, 'Error loading more resources')
        }
    })
}

export function loadMoreStacksCommand(explorer: CloudFormationExplorer) {
    return commands.registerCommand(commandKey('api.loadMoreStacks'), async (node?: StacksNode) => {
        if (!node) {
            const children = await explorer.getChildren()
            node = children.find((child) => child instanceof StacksNode) as StacksNode | undefined
            if (!node) {
                return
            }
        }

        if (node.contextValue !== 'stackSectionWithMore') {
            void window.showInformationMessage('No more stacks to load')
            return
        }

        const stacksNode = node
        await window.withProgress(
            {
                location: ProgressLocation.Notification,
                title: 'Loading More Stacks',
            },
            async () => {
                try {
                    await stacksNode.loadMoreStacks()
                    explorer.refresh(stacksNode)
                } catch (error) {
                    await handleLspError(error, 'Error loading more stacks')
                }
            }
        )
    })
}

export function searchResourceCommand(explorer: CloudFormationExplorer, resourcesManager: ResourcesManager) {
    return commands.registerCommand(commandKey('api.searchResource'), async (node: ResourceTypeNode) => {
        try {
            const identifier = await window.showInputBox({
                prompt: `Enter ${node.label} identifier to add to list`,
                placeHolder: 'Resource identifier must match exactly',
            })

            if (!identifier) {
                return
            }

            const result = await resourcesManager.searchResource(node.label as string, identifier)

            if (result.found) {
                void window.showInformationMessage(`${identifier} (${node.label}) has been added to the list`)
                explorer.refresh(node)
            } else {
                const action = await window.showErrorMessage(
                    `${node.label} with identifier '${identifier}' was not found. The identifier must match exactly.`,
                    'See Documentation'
                )
                if (action === 'See Documentation') {
                    void env.openExternal(Uri.parse(ResourceIdentifierDocumentationUrl))
                }
            }
        } catch (error) {
            await handleLspError(error, 'Error searching for resource')
        }
    })
}

export function refreshChangeSetsCommand(explorer: CloudFormationExplorer) {
    return commands.registerCommand(commandKey('stacks.refreshChangeSets'), async (node: StackChangeSetsNode) => {
        explorer.refresh(node)
    })
}

export function loadMoreChangeSetsCommand(explorer: CloudFormationExplorer) {
    return commands.registerCommand(commandKey('api.loadMoreChangeSets'), async (node: StackChangeSetsNode) => {
        try {
            await node.loadMoreChangeSets()
            explorer.refresh(node)
        } catch (error) {
            await handleLspError(error, 'Error loading more change sets')
        }
    })
}

export function viewStackCommand(
    coordinator: StackViewCoordinator,
    overviewProvider: StackOverviewWebviewProvider,
    outputsProvider: StackOutputsWebviewProvider,
    resourcesProvider: StackResourcesWebviewProvider
) {
    return commands.registerCommand(commandKey('stack.view'), async (node?: StackNode) => {
        try {
            let stackName: string | undefined

            if (node?.stack.StackName) {
                stackName = node.stack.StackName
            } else {
                stackName = await getStackName()
                if (!stackName) {
                    return
                }
            }

            await coordinator.setStack(stackName)

            await overviewProvider.showStackOverview(stackName)

            const stackStatus = coordinator.currentStackStatus

            await resourcesProvider.updateData(stackName)

            if (stackStatus && !isStackInTransientState(stackStatus)) {
                await outputsProvider.showOutputs(stackName)
            }

            await commands.executeCommand(commandKey('stack.overview.focus'))
        } catch (error) {
            await handleLspError(error, 'Error viewing stack')
        }
    })
}

export function createProjectCommand(uiInterface: CfnInitUiInterface) {
    return commands.registerCommand(commandKey('init.initializeProject'), async () => {
        await uiInterface.promptForCreate()
    })
}

export function addEnvironmentCommand(
    uiInterface: CfnInitUiInterface,
    cfnInit: CfnInitCliCaller,
    environmentManager: CfnEnvironmentManager
) {
    return commands.registerCommand(commandKey('init.addEnvironment'), async () => {
        try {
            if (await environmentManager.promptInitializeIfNeeded('Environment Addition')) {
                return
            }

            const environment = await uiInterface.collectEnvironmentConfig()
            if (!environment) {
                return
            }

            const result = await cfnInit.addEnvironments([environment])

            if (result.success) {
                void window.showInformationMessage(`Environment '${environment.name}' added successfully`)
            } else {
                showErrorMessage(`Failed to add environment: ${result.error}`)
            }
        } catch (error) {
            showErrorMessage(`Error adding environment: ${error}`)
        }
    })
}

export function removeEnvironmentCommand(cfnInit: CfnInitCliCaller, environmentManager: CfnEnvironmentManager) {
    return commands.registerCommand(commandKey('init.removeEnvironment'), async () => {
        try {
            if (await environmentManager.promptInitializeIfNeeded('Environment Deletion')) {
                return
            }

            // TODO: Show quickpick of environments instead of inputting it
            const envName = await getEnvironmentName()
            if (!envName) {
                return
            }

            const confirm = await window.showWarningMessage(`Remove environment '${envName}'?`, 'Remove', 'Cancel')
            if (confirm !== 'Remove') {
                return
            }

            const result = await cfnInit.removeEnvironment(envName)

            await environmentManager.refreshSelectedEnvironment()
            if (result.success) {
                void window.showInformationMessage(`Environment '${envName}' removed successfully`)
            } else {
                showErrorMessage(`Failed to remove environment: ${result.error}`)
            }
        } catch (error) {
            showErrorMessage(`Error removing environment: ${error}`)
        }
    })
}

export function addRelatedResourcesCommand(relatedResourcesManager: RelatedResourcesManager) {
    return commands.registerCommand(commandKey('api.addRelatedResources'), async (node?: ResourceTypeNode) => {
        const selectedResourceType = node?.typeName
        await relatedResourcesManager.addRelatedResources(selectedResourceType)
    })
}

export function selectEnvironmentCommand(explorer: CloudFormationExplorer): Disposable {
    return commands.registerCommand(commandKey('environment.select'), async () => {
        await explorer.environmentManager.selectEnvironment()
    })
}
