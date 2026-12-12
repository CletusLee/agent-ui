import { KeyRound, Pencil } from 'lucide-react'
import { useConnections } from '@/components/control/ConnectionManager'

export default function AuthToken() {
  const { active, edit } = useConnections()
  return (
    <div className="space-y-2 text-xs text-white">
      <div className="font-medium uppercase">Auth token</div>
      <button
        className="flex w-full items-center gap-2 rounded-lg bg-[#203242] p-3 hover:bg-[#2a3d4e]"
        onClick={() => edit(active, true)}
      >
        <KeyRound size={14} />
        {active?.anonymous
          ? 'Public access'
          : active?.token
            ? 'In memory'
            : active
              ? 'Add token'
              : 'Add AgentOS'}
        <Pencil size={13} className="ml-auto" />
      </button>
    </div>
  )
}
