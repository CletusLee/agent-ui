import type { Metadata } from 'next'
import '@fontsource/geist/400.css'
import '@fontsource/dm-mono/400.css'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { Toaster } from '@/components/ui/sonner'
import AppBody from './AppBody'
import './globals.css'
export const metadata: Metadata = {
  title: 'Agent UI',
  description:
    'A modern chat interface for AI agents built with Next.js, Tailwind CSS, and TypeScript. This template provides a ready-to-use UI for interacting with Agno agents.'
}

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en">
      <AppBody className="antialiased">
        <NuqsAdapter>{children}</NuqsAdapter>
        <Toaster />
      </AppBody>
    </html>
  )
}
