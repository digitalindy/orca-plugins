export type Limit = {
  label: string
  used: number
  minutes: number | null
  reset: number | null
  resetDescription: string | null
}

export type Provider = {
  id: string
  name: string
  updatedAt: number | null
  cached: boolean
  limits: Limit[]
}

export type Usage = { providers: Provider[]; unavailable: string[] }

declare module 'orca' {
  interface PluginRequests {
    'usage.read': { output: Usage }
  }
}
