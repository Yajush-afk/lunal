import marks from '../../../web/src/components/providers/sandbox-marks.json'
import { providerPaths } from './providerPaths'

export type Mark = {
  viewBox: string
  paths: { d: string; evenOdd?: boolean; transform?: string; opacity?: number; fill?: string }[]
  stroke?: number
}

export const providers = [
  'Agent37',
  'Beam',
  'Blaxel',
  'Boat',
  'CodeSandbox',
  'CreateOS',
  'Cubicle',
  'Daytona',
  'Freestyle',
  'Instabox',
  'Islo',
  'Koyeb',
  'LangSmith',
  'Maritime',
  'Modal',
  'Morph',
  'Northflank',
  'Promigence',
  'Sprites',
  'Superserve',
  'Tensorlake',
  'Unikraft',
  'Upstash',
  'Vercel',
]

export const logos: Record<string, Mark> = { ...(marks as Record<string, Mark>) }
for (const [id, d] of Object.entries(providerPaths)) logos[id] = { viewBox: '0 0 24 24', paths: [{ d }] }

export const gradients: Record<string, string[]> = {
  northflank: ['#668CFF', '#00BFB5', '#00CC7C'],
  unikraft: ['#0059E9', '#0094FF', '#00D9FD', '#00E8CE'],
}
