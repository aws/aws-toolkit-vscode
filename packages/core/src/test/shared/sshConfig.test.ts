/*!
 * Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
 * SPDX-License-Identifier: Apache-2.0
 */
import assert from 'assert'
import * as sinon from 'sinon'
import * as path from 'path'
import * as http from 'http'
import { ToolkitError } from '../../shared/errors'
import { Result } from '../../shared/utilities/result'
import { ChildProcess, ChildProcessResult } from '../../shared/utilities/processUtils'
import { SshConfig, ensureConnectScript, sshLogFileLocation } from '../../shared/sshConfig'
import { fileExists, makeTemporaryToolkitFolder } from '../../shared/filesystemUtilities'
import {
    DevEnvironmentId,
    bearerTokenCacheLocation,
    connectScriptPrefix,
    getCodeCatalystSsmEnv,
} from '../../codecatalyst/model'
import { StartDevEnvironmentSessionRequest } from '@aws-sdk/client-codecatalyst'
import { mkdir, readFile } from 'fs/promises'
import fs from '../../shared/fs/fs'
import { globals } from '../../shared'
import { getEc2SsmEnv } from '../../awsService/ec2/utils'

class MockSshConfig extends SshConfig {
    // State variables to track logic flow.
    public testIsWin: boolean = false
    public configSection: string = ''
    public exitCodeOverride: number = 0
    public stderrOverride: string = ''

    public async getProxyCommandWrapper(command: string): Promise<Result<string, ToolkitError>> {
        return await this.getProxyCommand(command)
    }

    public async testMatchSshSection(testSection: string) {
        this.configSection = testSection
        const result = await this.matchSshSection()
        this.configSection = ''
        return result
    }

    public async testVerifySshHostWrapper(proxyCommand: string, testSection: string) {
        this.configSection = testSection
        const result = this.verifySSHHost(proxyCommand)
        this.configSection = ''
        return result
    }

    protected override isWin() {
        return this.testIsWin
    }

    protected override async checkSshOnHost(): Promise<ChildProcessResult> {
        return {
            exitCode: this.exitCodeOverride,
            error: undefined,
            stdout: this.configSection,
            stderr: this.stderrOverride,
        }
    }

    public createSSHConfigSectionWrapper(proxyCommand: string): string {
        return this.createSSHConfigSection(proxyCommand)
    }
}

describe('VscodeRemoteSshConfig', async function () {
    let config: MockSshConfig

    const testCommand = 'test_connect'
    const testProxyCommand = `'${testCommand}' '%h'`

    before(function () {
        config = new MockSshConfig('sshPath', 'testHostNamePrefix', testCommand)
        config.testIsWin = false
    })

    describe('getProxyCommand', async function () {
        it('returns correct proxyCommand on non-windows', async function () {
            config.testIsWin = false
            const result = await config.getProxyCommandWrapper(testCommand)
            assert.ok(result.isOk())
            const command = result.unwrap()
            assert.strictEqual(command, testProxyCommand)
        })

        it('uses %n token for sagemaker_connect to preserve hostname case', async function () {
            const sagemakerConfig = new MockSshConfig('sshPath', 'testHostNamePrefix', 'sagemaker_connect')
            sagemakerConfig.testIsWin = false

            const result = await sagemakerConfig.getProxyCommandWrapper('sagemaker_connect')
            assert.ok(result.isOk())
            const command = result.unwrap()
            assert.strictEqual(command, `'sagemaker_connect' '%n'`)
        })

        it('uses %h token for hyperpod_connect', async function () {
            const hyperpodConfig = new MockSshConfig('sshPath', 'testHostNamePrefix', 'hyperpod_connect')
            hyperpodConfig.testIsWin = false

            const result = await hyperpodConfig.getProxyCommandWrapper('hyperpod_connect')
            assert.ok(result.isOk())
            const command = result.unwrap()
            assert.strictEqual(command, `'hyperpod_connect' '%h'`)
        })
    })

    describe('matchSshSection', async function () {
        beforeEach(function () {
            config.exitCodeOverride = 0
            config.stderrOverride = ''
        })

        it('returns ok with match when proxycommand is present', async function () {
            const testSection = `proxycommandfdsafdsafd${testProxyCommand}sa342432`
            const result = await config.testMatchSshSection(testSection)
            assert.ok(result.isOk())
            const match = result.unwrap()
            assert.ok(match)
        })

        it('returns ok result with undefined inside when proxycommand is not present', async function () {
            const testSection = `fdsafdsafdsa342432`
            const result = await config.testMatchSshSection(testSection)
            assert.ok(result.isOk())
            const match = result.unwrap()
            assert.strictEqual(match, undefined)
        })

        it('returns error when ssh check fails with non-zero exit code', async function () {
            config.exitCodeOverride = 255
            const testSection = `some config`
            const result = await config.testMatchSshSection(testSection)
            assert.ok(result.isErr())
            const error = result.err()
            assert.ok(error.message.includes('ssh check against host failed'))
            assert.ok(error.message.includes('255'))
        })

        it('explains how to fix an outdated `User %r` line rejected by OpenSSH', async function () {
            config.exitCodeOverride = 255
            config.stderrOverride = 'vdollar_percent_expand: unknown key %r\npercent_dollar_expand: failed'
            const result = await config.testMatchSshSection('some config')
            assert.ok(result.isErr())
            const error = result.err()
            assert.ok(error.message.includes(`User '%r'`), error.message)
            assert.ok(error.message.includes('testHostNamePrefix*'), error.message)
            assert.ok(error.message.includes('unknown key %r'), error.message)
        })
    })

    describe('verifySSHHost', async function () {
        let promptUserToConfigureSshConfigStub: sinon.SinonStub<
            [configSection: string | undefined, proxyCommand: string],
            Promise<void>
        >
        before(function () {
            promptUserToConfigureSshConfigStub = sinon.stub(SshConfig.prototype, 'promptUserToConfigureSshConfig')
        })

        beforeEach(function () {
            config.exitCodeOverride = 0
            promptUserToConfigureSshConfigStub.resetHistory()
        })

        after(function () {
            sinon.restore()
        })

        it('writes to ssh config if command not found.', async function () {
            const testSection = 'no-command-here'
            const result = await config.testVerifySshHostWrapper(testCommand, testSection)

            assert.ok(result.isOk())
            sinon.assert.calledOn(promptUserToConfigureSshConfigStub, config)
            sinon.assert.calledOnce(promptUserToConfigureSshConfigStub)
        })

        it('does not write to ssh config if command is find', async function () {
            const testSection = `this is some text that doesn't matter, but here proxycommand ${testProxyCommand}`
            const result = await config.testVerifySshHostWrapper(testCommand, testSection)

            assert.ok(result.isOk())
            sinon.assert.notCalled(promptUserToConfigureSshConfigStub)
        })
    })

    describe('createSSHConfigSection', async function () {
        const testKeyPath = 'path/to/keys'
        const newConfig = new MockSshConfig('sshPath', 'testHostNamePrefix', 'someScript', testKeyPath)
        const expectedIdentityFileString = `IdentityFile '${testKeyPath}'`

        it('section includes relevant script prefix', function () {
            const testScriptName = 'testScript'
            const section = config.createSSHConfigSectionWrapper(testScriptName)
            assert.ok(section.includes(testScriptName))
        })

        it('includes keyPath if included in the class', function () {
            const section = newConfig.createSSHConfigSectionWrapper('proxyCommand')
            assert.ok(section.match(expectedIdentityFileString))
        })

        it('does not set User, since OpenSSH 10+ rejects `User %r`', function () {
            for (const c of [newConfig, config]) {
                const section = c.createSSHConfigSectionWrapper('proxyCommand')
                assert.ok(!/^\s*User\s/im.test(section), section)
                assert.ok(!section.includes('%r'), section)
            }
        })

        it('omits IdentityFile field when keyPath not given', function () {
            const section = config.createSSHConfigSectionWrapper('proxyCommand')
            assert.ok(!section.match(expectedIdentityFileString))
        })

        it('uses SageMaker SSH config for hyperpod_connect (no IdentitiesOnly)', function () {
            const hyperpodConfig = new MockSshConfig('sshPath', 'smhp_', 'hyperpod_connect')
            const section = hyperpodConfig.createSSHConfigSectionWrapper('proxyCommand')
            assert.ok(!section.includes('IdentitiesOnly'))
            assert.ok(section.includes('proxyCommand'))
            assert.ok(section.includes('ForwardAgent no'))
            assert.ok(!section.includes('ForwardAgent yes'))
        })

        it('disables agent forwarding for sagemaker_connect', function () {
            const smConfig = new MockSshConfig('sshPath', 'sm_', 'sagemaker_connect')
            const section = smConfig.createSSHConfigSectionWrapper('proxyCommand')
            assert.ok(section.includes('ForwardAgent no'))
            assert.ok(!section.includes('ForwardAgent yes'))
        })
    })

    describe('sshLogFileLocation', async function () {
        it('combines service and id into proper log file', function () {
            const testService = 'testScript'
            const testId = 'id'
            const result = sshLogFileLocation(testService, testId)

            assert.ok(result.includes(testService))
            assert.ok(result.includes(testId))
            assert.ok(result.endsWith('.log'))
        })
    })
})

describe('CodeCatalyst Connect Script', function () {
    function isWithin(path1: string, path2: string): boolean {
        const rel = path.relative(path1, path2)
        return !path.isAbsolute(rel) && !rel.startsWith('..') && !!rel
    }

    it('can get a connect script path, adding a copy to global storage', async function () {
        const script = (await ensureConnectScript(connectScriptPrefix, globals.context)).unwrap().fsPath
        assert.ok(await fileExists(script))
        assert.ok(isWithin(globals.context.globalStorageUri.fsPath, script))
    })

    function createFakeServer(testDevEnv: DevEnvironmentId) {
        return http.createServer(async (req, resp) => {
            try {
                const data = await new Promise<string>((resolve, reject) => {
                    req.on('error', reject)
                    req.on('data', (d) => resolve(d.toString()))
                })

                const body = JSON.parse(data)
                const expected: Pick<StartDevEnvironmentSessionRequest, 'sessionConfiguration'> = {
                    sessionConfiguration: { sessionType: 'SSH' },
                }

                const expectedPath = `/v1/spaces/${testDevEnv.org.name}/projects/${testDevEnv.project.name}/devEnvironments/${testDevEnv.id}/session`

                assert.deepStrictEqual(body, expected)
                assert.strictEqual(req.url, expectedPath)
            } catch (e) {
                resp.writeHead(400, { 'Content-Type': 'application/json' })
                resp.end(JSON.stringify({ name: 'ValidationException', message: (e as Error).message }))

                return
            }

            resp.writeHead(200, { 'Content-Type': 'application/json' })
            resp.end(
                JSON.stringify({
                    tokenValue: 'a token',
                    streamUrl: 'some url',
                    sessionId: 'an id',
                })
            )
        })
    }

    it('can run the script with environment variables', async function () {
        const testDevEnv: DevEnvironmentId = {
            id: '01234567890',
            project: { name: 'project' },
            org: { name: 'org' },
        }

        const server = createFakeServer(testDevEnv)
        const address = await new Promise<string>((resolve, reject) => {
            server.on('error', reject)
            server.listen({ host: 'localhost', port: 28142 }, () => resolve(`http://localhost:28142`))
        })

        await fs.writeFile(bearerTokenCacheLocation(testDevEnv.id), 'token')
        const script = (await ensureConnectScript(connectScriptPrefix, globals.context)).unwrap().fsPath
        const env = getCodeCatalystSsmEnv('us-weast-1', 'echo', testDevEnv)
        env.CODECATALYST_ENDPOINT = address

        // This could be de-duped
        const isWindows = process.platform === 'win32'
        const cmd = isWindows ? 'powershell.exe' : script
        const args = isWindows ? ['-ExecutionPolicy', 'Bypass', '-File', script, 'bar'] : [script, 'bar']

        const output = await new ChildProcess(cmd, args).run({ spawnOptions: { env } })
        if (output.exitCode !== 0) {
            const logOutput = sshLogFileLocation('codecatalyst', testDevEnv.id)
            const message = `stderr:\n${output.stderr}\n\nlogs:\n${await readFile(logOutput)}`

            assert.fail(`Connect script should exit with a zero status:\n${message}`)
        }
    })

    describe('~/.ssh', function () {
        let tmpDir: string

        beforeEach(async function () {
            tmpDir = await makeTemporaryToolkitFolder()
            sinon.stub(fs, 'getUserHomeDir').returns(tmpDir)
        })

        afterEach(async function () {
            sinon.restore()
            await fs.delete(tmpDir, { recursive: true })
        })

        it('works if the .ssh directory is missing', async function () {
            ;(await ensureConnectScript(connectScriptPrefix, globals.context)).unwrap()
        })

        it('works if the .ssh directory exists but has different perms', async function () {
            await mkdir(path.join(tmpDir, '.ssh'), 0o777)
            ;(await ensureConnectScript(connectScriptPrefix, globals.context)).unwrap()
        })
    })
})

describe('EC2 Connect Script', function () {
    const selection = { instanceId: 'i-0123456789abcdef0', region: 'us-weast-1' }
    const session = {
        SessionId: 'test-session-id',
        StreamUrl: 'wss://ssmmessages.example/v1?a=1&b=2',
        TokenValue: 'a+token/=',
    }

    async function runScript(env: NodeJS.ProcessEnv) {
        const script = (await ensureConnectScript('ec2_connect', globals.context)).unwrap().fsPath
        const isWindows = process.platform === 'win32'
        const cmd = isWindows ? 'powershell.exe' : script
        const args = isWindows
            ? ['-ExecutionPolicy', 'Bypass', '-File', script, 'aws-ec2-host']
            : [script, 'aws-ec2-host']
        return new ChildProcess(cmd, args).run({ spawnOptions: { env } })
    }

    it('provides a connect script for the current platform', async function () {
        const script = (await ensureConnectScript('ec2_connect', globals.context)).unwrap().fsPath
        assert.ok(await fileExists(script))
        assert.strictEqual(path.extname(script), process.platform === 'win32' ? '.ps1' : '')
    })

    it('can run the script with environment variables', async function () {
        const env = getEc2SsmEnv(selection, 'echo', session)
        const output = await runScript(env)
        if (output.exitCode !== 0) {
            const logOutput = sshLogFileLocation('ec2', selection.instanceId)
            assert.fail(
                `Connect script should exit with a zero status:\nstderr:\n${output.stderr}\n\nlogs:\n${await readFile(logOutput)}`
            )
        }
        assert.ok(output.stdout.includes(session.StreamUrl), output.stdout)
        assert.ok(output.stdout.includes('StartSession'), output.stdout)
    })

    it('fails when a required variable is missing', async function () {
        const env = getEc2SsmEnv(selection, 'echo', session)
        delete env.TOKEN
        const output = await runScript(env)
        assert.notStrictEqual(output.exitCode, 0)
        const logs = await readFile(sshLogFileLocation('ec2', selection.instanceId), 'utf8')
        assert.ok(logs.includes('missing required arg: TOKEN'), logs)
    })
})
