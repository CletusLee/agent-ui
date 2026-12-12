import { FlaskConical } from 'lucide-react'
import { NuqsAdapter } from 'nuqs/adapters/next/app'
import { Toaster } from '@/components/ui/sonner'
import AppBody from './AppBody'
import Gate from './Gate'
import './globals.css'
import './mock.css'

export const metadata = { title: '[SIMULATION] Agent UI' }

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      {/* eslint-disable-next-line @next/next/no-head-element -- root layout in the isolated App Router copy */}
      <head>
        {/* These local scripts must finish before any workspace can mount. */}
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src="/control-data.js"></script>
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src="/control-fixture.js"></script>
        {/* Suite scripts */}
      </head>
      <AppBody className="antialiased">
        <div className="sample-notice" role="note">
          <strong>
            <FlaskConical size={15} /> MOCK DEVELOPMENT MODE
          </strong>
          <span>Simulated data only. No AgentOS or model calls.</span>
        </div>
        <Gate>
          <NuqsAdapter>{children}</NuqsAdapter>
          <Toaster />
        </Gate>
      </AppBody>
    </html>
  )
}
