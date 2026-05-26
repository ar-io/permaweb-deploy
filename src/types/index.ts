import type { Flag } from '@oclif/core/lib/interfaces'

export type SignerType = 'arweave' | 'ethereum' | 'kyve' | 'polygon'

export interface DeployOptions {
  'arns-name'?: string
  'arns-wallet'?: string
  'deploy-file': string
  'deploy-folder': string
  'private-key': string
  'sig-type': SignerType
  'solana-rpc-url': string
  'ttl-seconds': string
  undername: string
  'upload-wallet': string
}

export type DeployFlags = Partial<Record<keyof DeployOptions, Flag<string>>>

export interface UploadResult {
  id: string
  manifest?: {
    paths: Record<string, { id: string }>
  }
  manifestResponse?: {
    id: string
  }
}

export interface ArnsRecord {
  processId: string
  type: string
  undernames?: string[]
}
