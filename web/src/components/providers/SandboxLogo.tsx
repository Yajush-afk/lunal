import { useId } from 'react'
import { SiCodesandbox, SiFlydotio, SiKoyeb, SiModal, SiUpstash, SiVercel } from 'react-icons/si'
import { cx } from '@/components/ui/cx'
import MARKS from './sandbox-marks.json'

/*
 * Sandbox providers' marks, in their brands' colors. A brand color too dark
 * or too light for one mode gets a lighter or darker shade of itself there.
 * Brands that are black and white take the text color.
 */

/** A brand's color, light mode then dark. */
type Brand = readonly [light: string, dark: string]

const BRANDS: Record<string, Brand> = {
  e2b: ['#FF8800', '#FF8800'],
  sprites: ['#6B4FE8', '#A585F2'],
  upstash: ['#00B386', '#00E9A3'],
  morph: ['#E5383B', '#F25A5A'],
  superserve: ['#2FA346', '#B2FAB4'],
  boat: ['#263FA9', '#8197F5'],
  langsmith: ['#2B8FD6', '#80D0FF'],
  islo: ['#D9961F', '#FFD283'],
  cubicle: ['#B05930', '#D98A62'],
  luxor: ['#E5A512', '#FFC547'],
}

/** Brands whose mark is a gradient, from one corner to the other. */
const GRADIENTS: Record<string, string[]> = {
  northflank: ['#668CFF', '#00BFB5', '#00CC7C'],
  unikraft: ['#0059E9', '#0094FF', '#00D9FD', '#00E8CE'],
}

/** The text classes that color a mark in its brand's two shades, set as variables so the classes stay static. */
const brandStyle = (brand: Brand | undefined) =>
  brand ? ({ '--brand-light': brand[0], '--brand-dark': brand[1] } as React.CSSProperties) : undefined
const BRAND_CLASS = 'text-[var(--brand-light)] dark:text-[var(--brand-dark)]'

function E2bMark({ className }: { className?: string }) {
  return (
    <svg viewBox="115 128 282 254" fill="currentColor" fillRule="evenodd" className={className} aria-hidden>
      <path d="M170 138H387V372H170A45 45 0 0 1 125 327V183A45 45 0 0 1 170 138ZM202 208H387V220H202A6 6 0 0 1 202 208ZM202 290H387V302H202A6 6 0 0 1 202 290Z" />
    </svg>
  )
}

/** Daytona's pinwheel: eight bars turned around the centre. */
function DaytonaMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 192 192" fill="currentColor" className={className} aria-hidden>
      {Array.from({ length: 8 }, (_, i) => (
        <rect key={i} x="102" y="52" width="58" height="17" transform={`rotate(${i * 45} 96 96)`} />
      ))}
    </svg>
  )
}

/**
 * The other providers' marks, from their own logos (their sites' SVGs, or
 * their icons traced where there was no SVG), without their background tiles.
 */
interface Mark {
  viewBox: string
  /** `fill`: the path's own color (Agent37's two greens). */
  paths: { d: string; evenOdd?: boolean; transform?: string; opacity?: number; fill?: string }[]
  /** Drawn as lines this wide (Freestyle's cloud), not filled. */
  stroke?: number
}

function MarkSvg({ mark, gradient, className }: { mark: Mark; gradient?: string[]; className?: string }) {
  const id = useId()
  const paint = gradient ? `url(#${id})` : 'currentColor'
  return (
    <svg viewBox={mark.viewBox} className={className} aria-hidden>
      {gradient && (
        <defs>
          {/* Across the mark's box, bottom left to top right. */}
          <linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
            {gradient.map((color, i) => (
              <stop key={color} offset={i / (gradient.length - 1)} stopColor={color} />
            ))}
          </linearGradient>
        </defs>
      )}
      {mark.paths.map((path, i) => (
        <path
          key={i}
          d={path.d}
          transform={path.transform}
          opacity={path.opacity}
          fillRule={path.evenOdd ? 'evenodd' : undefined}
          {...(mark.stroke
            ? { fill: 'none', stroke: paint, strokeWidth: mark.stroke, strokeLinecap: 'round' as const }
            : { fill: path.fill ?? paint })}
        />
      ))}
    </svg>
  )
}

const markLogos = Object.fromEntries(
  Object.entries(MARKS as Record<string, Mark>).map(([id, mark]) => [
    id,
    ({ className }: { className?: string }) => <MarkSvg mark={mark} gradient={GRADIENTS[id]} className={className} />,
  ]),
)

const LOGOS: Record<string, (props: { className?: string }) => React.ReactNode> = {
  e2b: E2bMark,
  daytona: DaytonaMark,
  modal: ({ className }) => <SiModal className={cx('text-[#3DAA2A] dark:text-[#7FEE64]', className)} aria-hidden />,
  vercel: ({ className }) => <SiVercel className={className} aria-hidden />,
  sprites: ({ className }) => <SiFlydotio className={className} aria-hidden />,
  koyeb: ({ className }) => <SiKoyeb className={className} aria-hidden />,
  upstash: ({ className }) => <SiUpstash className={className} aria-hidden />,
  codesandbox: ({ className }) => <SiCodesandbox className={className} aria-hidden />,
  ...markLogos,
}

/** There's a real mark for this sandbox provider. */
export const hasSandboxLogo = (provider: string) => provider in LOGOS

export default function SandboxLogo({ provider, className }: { provider: string; className?: string }) {
  const Logo = LOGOS[provider]
  const brand = BRANDS[provider]
  if (!Logo) return null
  return (
    <span className={cx('inline-flex shrink-0', brand && BRAND_CLASS)} style={brandStyle(brand)}>
      <Logo className={cx('size-4 shrink-0', className)} />
    </span>
  )
}
