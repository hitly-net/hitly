import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, Text, View, StyleSheet } from 'react-native'
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router'
import { allowedActionsFor, type ContextItemRef } from '@hitly/core'
import { colors } from '../../src/theme'
import { useSession } from '../../src/providers/SessionProvider'
import { StatusHeader } from '../../src/components/detail/StatusHeader'
import { OriginCard } from '../../src/components/detail/OriginCard'
import { ContextMarkdown } from '../../src/components/detail/ContextMarkdown'
import { ArgsBlock } from '../../src/components/detail/ArgsBlock'
import { DecisionHistory } from '../../src/components/detail/DecisionHistory'
import { DecisionBar } from '../../src/components/detail/DecisionBar'
import { RetryResumeButton } from '../../src/components/detail/RetryResumeButton'
import { handleDecideError } from '../../src/components/detail/decide-helpers'
import {
  appendOpenedRef,
  localOpensForApproval,
  mergeOpenedRefs,
  shouldRecordOpen,
} from '../../src/components/detail/open-helpers'
import { shouldRecordPresented } from '../../src/components/detail/presented-trigger'
import { useAttention } from '../../src/providers/AttentionProvider'
import type { ApprovalDetail } from '../../src/types'

function isExpired(detail: ApprovalDetail) {
  if (detail.status === 'expired') return true
  if (!detail.expiresAt) return false
  const at = new Date(detail.expiresAt).getTime()
  return Number.isFinite(at) && at < Date.now()
}

export default function WorkItemDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { client, token, ready } = useSession()
  const { refresh, screenEpoch } = useAttention()
  const router = useRouter()
  const [detail, setDetail] = useState<ApprovalDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [openedRefs, setOpenedRefs] = useState<string[]>([])
  const openedForId = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!id) return
    setOpenedRefs((current) => {
      const next = localOpensForApproval(id, openedForId.current, current)
      openedForId.current = id
      return next
    })
  }, [id])

  useEffect(() => {
    if (!client || !id || !token) return
    let cancelled = false
    void client
      .approval(id)
      .then((next) => {
        if (!cancelled) setDetail(next)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load')
      })
    return () => {
      cancelled = true
    }
  }, [client, id, screenEpoch, token, reloadKey])

  // hitl-spec 5.2: record `presented` once when the ask is first shown to a
  // reviewer who can decide. Server-side it is idempotent; errors are ignored
  // (never block the reviewer). Decides also record presented implicitly, so a
  // lost request here cannot leave the evidence chain without a `presented`.
  const presentedForRef = useRef<string | null>(null)
  useEffect(() => {
    if (!client || !detail || !shouldRecordPresented(detail, presentedForRef.current)) return
    presentedForRef.current = detail.id
    void client.presented(detail.id).catch(() => {
      // best-effort only
    })
  }, [client, detail])

  if (!ready) return null
  if (!token) return <Redirect href="/(auth)/login" />
  if (!detail && !error) return <ActivityIndicator style={styles.loader} />
  if (error || !detail) {
    // A 404 here usually means the session is pointed at a workspace that does not
    // hold this approval (issue #250). Give the reviewer a way out and a reason,
    // instead of a red wall with no back button.
    return (
      <View style={styles.errorScreen}>
        <Text style={styles.errorText}>{error ?? 'This request could not be loaded.'}</Text>
        <Text style={styles.errorHint}>
          It may live in a different workspace. Pick another workspace on the Workspace screen, then retry.
        </Text>
        <Pressable
          onPress={() => {
            setError(null)
            setDetail(null)
            setReloadKey((key) => key + 1)
          }}
          style={styles.errorAction}
        >
          <Text style={styles.errorActionLabel}>Retry</Text>
        </Pressable>
        <Pressable onPress={() => router.replace('/(tabs)')} style={styles.errorAction}>
          <Text style={styles.errorActionLabel}>Back to inbox</Text>
        </Pressable>
      </View>
    )
  }

  const allowed = allowedActionsFor(detail.envelope.allowedActions)
  const expired = isExpired(detail)

  /**
   * Context refs this reviewer has opened (per-reviewer gating, hitl-spec 3.7):
   * the host-recorded opens hydrated with the detail payload (S10) unioned with
   * taps from this screen, so re-entering does not force opening items again.
   */
  const openedContextRefs = mergeOpenedRefs(detail.openedRefs, openedRefs)
  const approvalId = detail.id

  /**
   * Open a gating (mustOpen) context item and record the open: the host refuses an
   * answer while a must-open item has no recorded `opened` event for this reviewer
   * (spec 3.7/5.2), so a plain Linking.openURL without this report would dead-end
   * the reviewer with a 400 on submit.
   */
  async function openContextItem(item: ContextItemRef) {
    if (item.url) {
      void Linking.openURL(item.url).catch(() => undefined)
    }
    if (!client || !shouldRecordOpen(item.ref, openedContextRefs)) return
    try {
      await client.open(approvalId, item.ref)
      setOpenedRefs((current) => appendOpenedRef(current, item.ref))
    } catch {
      // The open was not recorded; the item keeps gating the answer until it is opened again.
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <StatusHeader
        detail={detail}
        onForceCancel={
          detail.canCancel
            ? () => {
                Alert.alert(
                  'Force cancel',
                  'Close this work item without resuming the origin? Use this when the run is no longer suspended or cannot accept a decision.',
                  [
                    { text: 'Keep open', style: 'cancel' },
                    {
                      text: 'Force cancel',
                      style: 'destructive',
                      onPress: () => {
                        void client
                          ?.cancel(detail.id)
                          .then(async () => {
                            await refresh()
                            const next = await client.approval(detail.id)
                            setDetail(next)
                          })
                          .catch((err) => setError(err instanceof Error ? err.message : 'Cancel failed'))
                      },
                    },
                  ],
                )
              }
            : undefined
        }
      />
      {expired ? <Text style={styles.error}>This work item has expired.</Text> : null}
      <OriginCard fields={detail.originFields} />
      <ContextMarkdown
        value={detail.envelope.contextMarkdown}
        externalUrls={detail.envelope.externalUrls}
        attachments={detail.envelope.attachments}
        onOpenItem={openContextItem}
      />
      <ArgsBlock args={detail.envelope.action.args} />
      <DecisionHistory
        decisions={detail.decisions}
        answer={detail.answer}
        answerSchema={detail.answerSchema ?? detail.envelope.answerSchema}
      />
      {detail.evidenceReceipt ? (
        <Pressable
          style={styles.receiptLink}
          onPress={() => {
            if (detail.evidenceReceipt) {
              void Linking.openURL(detail.evidenceReceipt.storeUri)
            }
          }}
        >
          <Text style={styles.receiptText}>View evidence receipt</Text>
        </Pressable>
      ) : null}
      {detail.canAct && !expired ? (
        <DecisionBar
          allowed={allowed}
          envelope={detail.envelope}
          openedRefs={openedContextRefs}
          onOpen={openContextItem}
          onDecide={async (decision, extra) => {
            try {
              await client?.decide(detail.id, { decision, ...extra })
              await refresh()
              router.back()
            } catch (err) {
              const outcome = await handleDecideError(async () => {
                const result = await client?.approval(detail.id).catch(() => null)
                return result ?? null
              })
              if (outcome.action === 'stay') {
                setDetail(outcome.detail)
                await refresh()
              }
              throw err
            }
          }}
        />
      ) : null}
      {detail.status === 'failed_resume' && detail.canAct ? (
        <RetryResumeButton
          onPress={() => {
            void client
              ?.retryResume(detail.id)
              .then(() => client.approval(detail.id).then(setDetail))
              .catch((err) => setError(err instanceof Error ? err.message : 'Retry failed'))
          }}
        />
      ) : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { padding: 16, backgroundColor: colors.bg, paddingBottom: 48 },
  loader: { marginTop: 48 },
  error: { padding: 16, color: colors.danger },
  errorScreen: { padding: 16, backgroundColor: colors.bg, gap: 8 },
  errorText: { color: colors.danger, fontSize: 15 },
  errorHint: { color: colors.muted, fontSize: 13 },
  errorAction: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 4,
  },
  errorActionLabel: { fontSize: 14, color: colors.text, fontWeight: '600' },
  receiptLink: { marginTop: 16, paddingVertical: 8 },
  receiptText: { fontSize: 14, color: colors.accent, textDecorationLine: 'underline' },
})
