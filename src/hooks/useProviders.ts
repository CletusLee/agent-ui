'use client'

import { useEffect, useMemo } from 'react'
import { useStore } from '@/store'
import { clearDerivedCache } from '@/providers/derivedMetadataProvider'
import { buildProviderScope } from '@/providers/scope'
import {
  clearProviderScopeDiagnostics,
  getConnectionSourcePreferences,
  hydrateProviderStore,
  useProviderStore
} from '@/providers/store'

export function useActiveProviderScope() {
  const activeId = useStore((s) => s.activeId)
  const connections = useStore((s) => s.connections)
  const isEndpointActive = useStore((s) => s.isEndpointActive)
  const evidenceScope = useStore((s) => s.evidenceScope)
  const evidenceVersion = useStore((s) => s.evidenceVersion)
  const bindingsByConnection = useProviderStore((s) => s.bindingsByConnection)

  useEffect(() => {
    hydrateProviderStore()
  }, [])

  const connection = connections.find((row) => row.id === activeId)
  const binding = connection ? bindingsByConnection[connection.id] : undefined
  const connId = connection?.id ?? ''
  const connBaseUrl = connection?.baseUrl ?? ''
  const connRevision = connection?.revision ?? 0
  const connToken = connection?.token ?? ''
  const connAnonymous = Boolean(connection?.anonymous)
  const connExtensionsKey = (connection?.extensions ?? []).join(',')
  const infoVersion = evidenceVersion ?? connection?.checks.info?.version
  const infoOsId = binding?.deploymentId ?? connection?.checks.info?.osId
  const langfuseProjectId = binding?.langfuseProjectId

  const scope = useMemo(() => {
    if (!connId || !connBaseUrl || !isEndpointActive) return undefined
    return buildProviderScope(
      {
        id: connId,
        baseUrl: connBaseUrl,
        revision: connRevision,
        token: connToken,
        anonymous: connAnonymous,
        extensions: connExtensionsKey
          ? (connExtensionsKey.split(',') as NonNullable<typeof connection>['extensions'])
          : [],
        checks: {}
      },
      {
        dataVersion: infoVersion,
        deploymentId: infoOsId,
        projectId: langfuseProjectId
      }
    )
  }, [
    connId,
    connBaseUrl,
    connRevision,
    connToken,
    connAnonymous,
    connExtensionsKey,
    infoVersion,
    infoOsId,
    langfuseProjectId,
    isEndpointActive
  ])

  useEffect(() => {
    if (!scope) return
    const onAbort = () => {
      clearDerivedCache(scope.scopeKey)
      clearProviderScopeDiagnostics(scope.scopeKey)
    }
    evidenceScope.signal.addEventListener('abort', onAbort, { once: true })
    return () => {
      evidenceScope.signal.removeEventListener('abort', onAbort)
    }
  }, [scope, evidenceScope])

  return { connection, binding, scope }
}

export function useSourcePreferences() {
  const activeId = useStore((s) => s.activeId)
  const connections = useStore((s) => s.connections)
  const preferencesByConnection = useProviderStore(
    (s) => s.preferencesByConnection
  )
  const connection = connections.find((row) => row.id === activeId)
  return useMemo(() => {
    void preferencesByConnection
    if (!connection) return undefined
    return getConnectionSourcePreferences(connection.id, connection.extensions)
  }, [connection, preferencesByConnection])
}
