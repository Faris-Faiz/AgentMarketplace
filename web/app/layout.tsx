import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = { title: 'Agentic Marketplace', description: 'Buyer and seller agents shop and negotiate; you set the terms and approve the deal' }
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>
}
