import DirectApp from '@/components/control/DirectApp'
import { ControlPlaneConfigError, getControlPlaneMode } from '@/lib/server/controlPlane/config'

export const dynamic = 'force-dynamic'

export default function Home() {
  try {
    const mode = getControlPlaneMode()
    return <DirectApp mode={mode} />
  } catch (err) {
    const message =
      err instanceof ControlPlaneConfigError
        ? 'Control Plane mode configuration is invalid. Refusing to start or fall back to Direct mode.'
        : 'Control Plane initialization error.'
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f5f7fa] p-6 text-[#172536]">
        <section
          role="alert"
          className="max-w-lg rounded-xl border border-[#ebb7b9] bg-white p-6 shadow-sm"
        >
          <h1 className="text-lg font-bold text-[#8c2228]">Startup configuration error</h1>
          <p className="mt-2 text-sm text-[#36495e]">{message}</p>
        </section>
      </main>
    )
  }
}
