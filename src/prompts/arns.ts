import { confirm, input, select } from '@inquirer/prompts'

import { validateArnsName, validateSolanaRpcUrl, validateTtl } from '../utils/validators.js'

export interface AdvancedOptions {
  maxTokenAmount?: string
  onDemand?: string
  solanaRpcUrl: string
  ttlSeconds: string
  undername: string
}

export async function promptArnsName(): Promise<string> {
  return input({
    message: 'Enter your ArNS name:',
    required: true,
    validate: validateArnsName,
  })
}

export async function promptUndername(): Promise<string> {
  return input({
    default: '@',
    message: 'Enter undername (subdomain):',
  })
}

export async function promptTtl(): Promise<string> {
  return input({
    default: '60',
    message: 'Enter TTL in seconds:',
    validate: validateTtl,
  })
}

export async function promptSolanaRpcUrl(): Promise<string> {
  const networkChoice = await select({
    choices: [
      { name: 'Mainnet', value: 'mainnet' },
      { name: 'Devnet', value: 'devnet' },
      { name: 'Custom RPC URL', value: 'custom' },
    ],
    default: 'mainnet',
    message: 'Select Solana network:',
  })

  if (networkChoice === 'custom') {
    return input({
      message: 'Enter Solana RPC URL:',
      validate: validateSolanaRpcUrl,
    })
  }

  return networkChoice === 'mainnet'
    ? 'https://api.mainnet-beta.solana.com'
    : 'https://api.devnet.solana.com'
}

export async function promptAdvancedOptions(): Promise<AdvancedOptions | null> {
  const wantsAdvanced = await confirm({
    default: false,
    message: 'Configure advanced options?',
  })

  if (!wantsAdvanced) {
    return null
  }

  const undername = await promptUndername()
  const ttlSeconds = await promptTtl()
  const solanaRpcUrl = await promptSolanaRpcUrl()

  const wantsOnDemand = await confirm({
    default: false,
    message: 'Enable on-demand payment?',
  })

  let onDemand: string | undefined
  let maxTokenAmount: string | undefined

  if (wantsOnDemand) {
    onDemand = await select({
      choices: [
        { name: 'ARIO', value: 'ario' },
        { name: 'ETH (Base Network)', value: 'base-eth' },
      ],
      message: 'Select payment token:',
    })

    maxTokenAmount = await input({
      message: 'Enter maximum token amount:',
      validate(value: string) {
        const num = Number.parseFloat(value)
        if (Number.isNaN(num) || num <= 0) {
          return 'Please enter a valid positive number'
        }

        return true
      },
    })
  }

  return {
    maxTokenAmount,
    onDemand,
    solanaRpcUrl,
    ttlSeconds,
    undername,
  }
}
