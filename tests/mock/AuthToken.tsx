import { FlaskConical, Pencil } from 'lucide-react'
import { useConnections } from '@/components/control/ConnectionManager'
import { examples, scenarios } from '@/components/control/examples'

export default function ScenarioButton() {
  const { active, edit } = useConnections()
  return (
    <div className="space-y-2 text-xs text-white">
      <div className="font-medium uppercase">Test scenario</div>
      <button
        className="flex w-full items-center gap-2 rounded-lg bg-[#203242] p-3 hover:bg-[#2a3d4e]"
        onClick={() => edit(active)}
      >
        <FlaskConical size={14} />
        {active ? scenarios[examples().scenario(active.id)][0] : 'Add example'}
        <Pencil size={13} className="ml-auto" />
      </button>
    </div>
  )
}
