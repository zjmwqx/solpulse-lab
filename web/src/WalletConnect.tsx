import { getWallets } from '@wallet-standard/app'
import { ChevronRight, Wallet } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Dialog, Notice } from './components'
import { isSolanaAddress } from './format'

type Provider = {
  isPhantom?: boolean
  isSolflare?: boolean
  publicKey?: { toString: () => string }
  connect: () => Promise<{ publicKey?: { toString: () => string } } | void>
}

type ConnectOption = {
  name: string
  connect: () => Promise<string>
}

function installedWallets(): ConnectOption[] {
  const browser = window as Window & {
    phantom?: { solana?: Provider }
    solana?: Provider
    solflare?: Provider
  }
  const options: ConnectOption[] = []
  const standards = getWallets().get()
  const injected = {
    Phantom: browser.phantom?.solana ?? (browser.solana?.isPhantom ? browser.solana : undefined),
    Solflare: browser.solflare ?? (browser.solana?.isSolflare ? browser.solana : undefined),
  }

  for (const name of ['Phantom', 'Solflare'] as const) {
    const standard = standards.find((wallet) => wallet.name.toLowerCase() === name.toLowerCase() && wallet.chains.some((chain) => chain.startsWith('solana:')))
    const standardConnect = standard?.features['standard:connect'] as { connect: () => Promise<{ accounts: readonly { address: string; chains: readonly string[] }[] }> } | undefined
    const provider = injected[name]

    if (standardConnect) {
      options.push({
        name,
        connect: async () => {
          const { accounts } = await standardConnect.connect()
          return accounts.find((account) => account.chains.some((chain) => chain.startsWith('solana:')))?.address ?? ''
        },
      })
    } else if (provider) {
      options.push({
        name,
        connect: async () => {
          const result = await provider.connect()
          return (result?.publicKey ?? provider.publicKey)?.toString() ?? ''
        },
      })
    }
  }

  return options
}

export function WalletConnect({ current, onChoose, onClose }: { current: string, onChoose: (address: string) => void, onClose: () => void }) {
  const [input, setInput] = useState(current)
  const [options, setOptions] = useState(installedWallets)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const refresh = () => setOptions(installedWallets())
    const offRegister = getWallets().on('register', refresh)
    const offUnregister = getWallets().on('unregister', refresh)
    return () => {
      offRegister()
      offUnregister()
    }
  }, [])

  function choose(value: string) {
    const address = value.trim()
    if (!isSolanaAddress(address)) {
      setError('Enter a valid Solana public address.')
      return
    }
    onChoose(address)
  }

  async function connect(option: ConnectOption) {
    setPending(true)
    setError('')
    try {
      const address = await option.connect()
      if (address) choose(address)
      else setError('The wallet returned no Solana account.')
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The wallet connection was interrupted.')
    } finally {
      setPending(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    choose(input)
  }

  return <Dialog title="Select a Solana wallet" onClose={onClose}>
    <p className="dialog-subtitle">Use a browser extension or paste a public address for a read-only audit.</p>
    {options.length ? <div className="wallet-options">
      {options.map((option) => <button className="sample-wallet" type="button" key={option.name} disabled={pending} onClick={() => void connect(option)}>
        <Wallet size={17} aria-hidden="true" /><span>{option.name}</span><ChevronRight size={15} aria-hidden="true" />
      </button>)}
    </div> : <p className="wallet-detection">Phantom or Solflare was not detected in this browser.</p>}
    <form className="wallet-form" onSubmit={submit}>
      <label className="field"><span className="field-label">Public address</span>
        <input className="mono" type="text" value={input} onChange={(event) => setInput(event.target.value)} placeholder="Paste a Solana address" required autoComplete="off" spellCheck={false} />
      </label>
      {error && <Notice danger>{error}</Notice>}
      <button className="button button-primary" type="submit" disabled={pending}>Use wallet address</button>
      {current && <button className="button" type="button" disabled={pending} onClick={() => onChoose('')}>Clear selected address</button>}
    </form>
  </Dialog>
}
