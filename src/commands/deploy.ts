import fs from 'node:fs'

import { ANT, ARIO, DEVNET_PROGRAM_IDS } from '@ar.io/sdk'
import { Command } from '@oclif/core'
import { createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'
import ora from 'ora'

import { type DeployConfig, deployFlagConfigs } from '../constants/flags.js'
import { promptAdvancedOptions } from '../prompts/arns.js'
import { getUploadWalletConfig, promptArnsWallet } from '../prompts/wallet.js'
import { chalk } from '../utils/chalk.js'
import { extractFlags, resolveConfig } from '../utils/config-resolver.js'
import { type DisplayRow, formatDisplayRows, formatUploadError } from '../utils/display.js'
import { hyperbeamBundlerLink } from '../utils/hyperbeam-uploader.js'
import { expandPath } from '../utils/path.js'
import { createSolanaSigner } from '../utils/signer.js'
import { runUploadWorkflow } from '../workflows/upload-workflow.js'

function wsUrlFromRpcUrl(rpcUrl: string): string {
  const url = new URL(rpcUrl)
  const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (isLocalhost && url.port === '8899') {
    url.port = '8900'
  }

  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

export default class Deploy extends Command {
  static override args = {}

  static override description = 'Deploy an application to the permaweb with optional ArNS update'

  static override examples = [
    '<%= config.bin %> deploy --upload-wallet ./wallet.json',
    '<%= config.bin %> deploy --upload-wallet ./wallet.json --deploy-folder ./dist',
    '<%= config.bin %> deploy --upload-wallet ./wallet.json --deploy-file ./dist/index.html',
    '<%= config.bin %> deploy --upload-wallet ./wallet.json --uploader-type hyperbeam --uploader https://hyperbeam.example.com',
    '<%= config.bin %> deploy --upload-wallet ./wallet.json --arns-wallet <base58-key> --use-arns --arns-name my-app',
    '<%= config.bin %> deploy --upload-wallet ./wallet.json --arns-wallet <base58-key> --use-arns --arns-name my-app --undername staging',
    '<%= config.bin %> deploy --upload-wallet ./wallet.json --arns-wallet <base58-key> --use-arns --arns-name my-app --devnet',
  ]

  static override flags = extractFlags(deployFlagConfigs)

  public async run(): Promise<void> {
    try {
      const { flags } = await this.parse(Deploy)

      const useArns = Boolean(flags['use-arns'] || flags['arns-name'])
      const interactive = useArns && !flags['arns-name']

      if (interactive) {
        this.log(chalk.bold(chalk.cyan('\nInteractive ArNS Deployment Mode\n')))
      }

      const baseConfig = (await resolveConfig<typeof deployFlagConfigs>(deployFlagConfigs, flags, {
        interactive,
      })) as DeployConfig

      let walletConfig: { privateKey?: string; wallet?: string } = {
        privateKey: baseConfig['private-key'],
        wallet: baseConfig['upload-wallet'],
      }

      const shouldPromptWallet =
        !baseConfig['upload-wallet'] &&
        !baseConfig['private-key'] &&
        (interactive || !process.env.DEPLOY_KEY?.trim())

      if (shouldPromptWallet) {
        const config = await getUploadWalletConfig()
        walletConfig = {
          privateKey: config.privateKey,
          wallet: config.wallet,
        }
      }

      let arnsWalletKey = baseConfig['arns-wallet'] || process.env.ARNS_WALLET || ''
      if (useArns && !arnsWalletKey && process.stdin.isTTY) {
        arnsWalletKey = await promptArnsWallet()
      }

      let advancedOptions:
        | {
            maxTokenAmount?: string
            onDemand?: string
            solanaRpcUrl: string
            ttlSeconds: string
            undername: string
          }
        | undefined

      if (interactive) {
        const options = await promptAdvancedOptions()
        advancedOptions = options || undefined
      }

      const effectiveCacheMaxEntries = baseConfig['no-dedupe']
        ? 0
        : baseConfig['dedupe-cache-max-entries']

      const isDevnet = baseConfig.devnet
      const resolvedRpcUrl = isDevnet
        ? 'https://api.devnet.solana.com'
        : advancedOptions?.solanaRpcUrl || baseConfig['solana-rpc-url']

      const deployConfig: DeployConfig = {
        'arns-name': baseConfig['arns-name'],
        'arns-wallet': arnsWalletKey || baseConfig['arns-wallet'],
        'dedupe-cache-max-entries': effectiveCacheMaxEntries,
        'deploy-file': baseConfig['deploy-file'],
        'deploy-folder': baseConfig['deploy-folder'],
        devnet: isDevnet,
        'hyperbeam-ao-state-url': baseConfig['hyperbeam-ao-state-url'],
        'hyperbeam-auto-fund': baseConfig['hyperbeam-auto-fund'],
        'hyperbeam-fund-amount': baseConfig['hyperbeam-fund-amount'],
        'hyperbeam-ledger-id': baseConfig['hyperbeam-ledger-id'],
        'hyperbeam-token-id': baseConfig['hyperbeam-token-id'],
        'hyperbeam-upload-path': baseConfig['hyperbeam-upload-path'],
        'max-token-amount': advancedOptions?.maxTokenAmount || baseConfig['max-token-amount'],
        'no-dedupe': baseConfig['no-dedupe'],
        'on-demand': advancedOptions?.onDemand || baseConfig['on-demand'],
        'private-key': walletConfig.privateKey,
        'sig-type': baseConfig['sig-type'],
        'solana-rpc-url': resolvedRpcUrl,
        'ttl-seconds': advancedOptions?.ttlSeconds || baseConfig['ttl-seconds'],
        undername: advancedOptions?.undername || baseConfig.undername,
        'upload-wallet': walletConfig.wallet,
        uploader: baseConfig.uploader,
        'uploader-type': baseConfig['uploader-type'],
        'use-arns': useArns,
      }

      if (interactive) {
        this.log('')
      }

      let deployKey: string
      if (deployConfig['upload-wallet']) {
        const walletPath = expandPath(deployConfig['upload-wallet'])
        if (!fs.existsSync(walletPath)) {
          this.error(`Wallet file [${deployConfig['upload-wallet']}] does not exist`)
        }

        const walletContent = fs.readFileSync(walletPath, 'utf8')
        deployKey =
          deployConfig['sig-type'] === 'arweave'
            ? Buffer.from(walletContent).toString('base64')
            : walletContent.trim()
      } else if (deployConfig['private-key']) {
        deployKey =
          deployConfig['sig-type'] === 'arweave'
            ? Buffer.from(deployConfig['private-key']).toString('base64')
            : deployConfig['private-key'].trim()
      } else {
        deployKey = process.env.DEPLOY_KEY || ''
        if (!deployKey) {
          this.error(
            'DEPLOY_KEY environment variable not set. Use --upload-wallet, --private-key, or set DEPLOY_KEY',
          )
        }
      }

      this.log(chalk.bold(chalk.cyan('\nStarting deployment...\n')))
      try {
        if (!deployConfig['use-arns']) {
          const { transactionId: txOrManifestId } = await runUploadWorkflow(
            deployKey,
            deployConfig,
            {
              error: (msg) => this.error(msg),
            },
          )

          this.log('')

          const bundlerLink =
            deployConfig['uploader-type'] === 'hyperbeam' && deployConfig.uploader
              ? hyperbeamBundlerLink(
                  deployConfig.uploader,
                  txOrManifestId,
                  !deployConfig['deploy-file'],
                )
              : undefined

          const rows: DisplayRow[] = [['Tx ID', chalk.green(txOrManifestId)]]
          if (deployConfig.uploader) {
            rows.push(
              ['Bundler service', chalk.cyan(deployConfig.uploader)],
              ['Uploader type', chalk.cyan(deployConfig['uploader-type'])],
            )
          }

          if (bundlerLink) {
            rows.push(['Bundler link', chalk.yellow(bundlerLink)])
          }

          rows.push(['Arweave URL', chalk.yellow(`https://arweave.net/${txOrManifestId}`)])

          this.log(chalk.bold(chalk.green('Deployment Successful!')))
          this.log(formatDisplayRows(rows))

          return
        }

        const arnsName = deployConfig['arns-name']
        if (!arnsName) {
          this.error('--use-arns requires --arns-name')
        }

        if (!deployConfig['arns-wallet']) {
          this.error(
            'ArNS operations require a Solana private key. Use --arns-wallet <base58-key> or set the ARNS_WALLET environment variable.',
          )
        }

        const spinner = ora()

        spinner.start('Initializing Solana signer')
        const solanaSigner = await createSolanaSigner(deployConfig['arns-wallet'])
        spinner.succeed('Solana signer initialized')

        const rpcUrl = deployConfig['solana-rpc-url']
        const rpc = createSolanaRpc(rpcUrl)
        const rpcSubscriptions = createSolanaRpcSubscriptions(wsUrlFromRpcUrl(rpcUrl))

        spinner.start('Initializing ARIO')
        const programIds = deployConfig.devnet
          ? {
              antProgramId: DEVNET_PROGRAM_IDS.ant,
              arnsProgramId: DEVNET_PROGRAM_IDS.arns,
              coreProgramId: DEVNET_PROGRAM_IDS.core,
              garProgramId: DEVNET_PROGRAM_IDS.gar,
            }
          : {}
        const ario = ARIO.init({ rpc, ...programIds })
        spinner.succeed('ARIO initialized')

        spinner.start(`Fetching ArNS record for ${chalk.yellow(arnsName)}`)
        const arnsNameRecord = await ario.getArNSRecord({ name: arnsName }).catch(() => {
          spinner.fail(`ArNS name ${chalk.red(arnsName)} does not exist`)
          this.error(`ArNS name [${arnsName}] does not exist`)
        })

        spinner.succeed(`ArNS record fetched for ${chalk.green(arnsName)}`)

        const { transactionId: txOrManifestId } = await runUploadWorkflow(deployKey, deployConfig, {
          error: (msg) => this.error(msg),
        })

        this.log('')

        spinner.start('Updating ANT record')
        const ant = await ANT.init({
          processId: arnsNameRecord.processId,
          rpc,
          rpcSubscriptions,
          signer: solanaSigner,
          ...(deployConfig.devnet ? { antProgramId: DEVNET_PROGRAM_IDS.ant } : {}),
        })

        await ant.setRecord({
          transactionId: txOrManifestId,
          ttlSeconds: Number.parseInt(deployConfig['ttl-seconds'], 10),
          undername: deployConfig.undername,
        })

        spinner.succeed('ANT record updated')

        const bundlerLink =
          deployConfig['uploader-type'] === 'hyperbeam' && deployConfig.uploader
            ? hyperbeamBundlerLink(
                deployConfig.uploader,
                txOrManifestId,
                !deployConfig['deploy-file'],
              )
            : undefined

        const rows: DisplayRow[] = [['Tx ID', chalk.green(txOrManifestId)]]
        if (deployConfig.uploader) {
          rows.push(
            ['Bundler service', chalk.cyan(deployConfig.uploader)],
            ['Uploader type', chalk.cyan(deployConfig['uploader-type'])],
          )
        }

        if (bundlerLink) {
          rows.push(['Bundler link', chalk.yellow(bundlerLink)])
        }

        rows.push(
          ['ArNS Name', chalk.yellow(arnsName)],
          ['Undername', chalk.yellow(deployConfig.undername)],
          ['ANT', chalk.cyan(arnsNameRecord.processId)],
          ['Solana RPC', chalk.gray(rpcUrl)],
          ['TTL Seconds', chalk.blue(deployConfig['ttl-seconds'])],
          ['Arweave URL', chalk.yellow(`https://arweave.net/${txOrManifestId}`)],
        )

        this.log(chalk.bold(chalk.green('Deployment Successful!')))
        this.log(formatDisplayRows(rows))
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        const normalizedError = errorMessage.startsWith('Upload failed:')
          ? errorMessage.replace(/^Upload failed:\s*/, '')
          : errorMessage

        if (errorMessage.startsWith('Upload failed:') && !process.env.CI && process.stdout.isTTY) {
          this.log(`\n${formatUploadError(normalizedError, 'Deployment failed')}`)
          this.exit(1)
        }

        this.error(chalk.red(`Deployment failed: ${errorMessage}`))
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'ExitPromptError') {
        this.log(chalk.yellow('\n\nDeployment cancelled'))
        this.exit(0)
      }

      throw error
    }
  }
}
