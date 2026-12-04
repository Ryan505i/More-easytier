<script setup lang="ts">
import type { Api } from 'easytier-frontend-lib'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { NetworkTypes, Utils } from 'easytier-frontend-lib'
import { Button, InputText, Message, Password, SelectButton, Tag } from 'primevue'
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { buildInvite, displayPeerAddr, looksLikeInvite, normalizePeerUri, parseInvite } from '../composables/invite'
import {
  carriesTraffic,
  DEFAULT_SHARED_NODES,
  loadSharedNodes,
  loadSharedNodesEnabled,
  pickSharedNodes,
  saveSharedNodes,
  saveSharedNodesEnabled,
} from '../composables/shared_nodes'

/**
 * The guided first screen, in two modes that ask for different things.
 *
 * A name and a secret let two nodes trust each other. They are not how the two
 * find each other: with no shared address each keeps its network to itself, so
 * equal names are a credential, not a meeting point. Both modes therefore end
 * with an address to exchange, and the join mode ends with one to send *back* --
 * the sender of an invite learns nothing about who accepted it, so without that
 * return leg the first side can only wait.
 */
const props = defineProps<{ api: Api.RemoteClient }>()

const emit = defineEmits<{
  (e: 'created', instanceId: string): void
  (e: 'advanced'): void
  (e: 'details'): void
  (e: 'error', message: string): void
  (e: 'longcode', secret: string): void
}>()

type Mode = 'create' | 'join'

const { t } = useI18n()

const mode = ref<Mode>('create')

const formName = ref('')
const formSecret = ref('')
/// Where the friend is reachable. Optional on purpose: it cannot always be known
/// before the two meet, and the card says what a missing address means instead of
/// pretending the network is waiting for someone.
const peerAddr = ref('')
/// The invite a joiner was handed, before it is read.
const pastedInvite = ref('')
const busy = ref(false)
const failure = ref('')

/// Which side this card is: the one that made the network, or the one that
/// accepted an invite. It decides what the result card offers to send.
const isJoin = ref(false)

/// The instance this card made, kept so the card can report on it afterwards.
const madeId = ref<string | undefined>(undefined)
const madeDetail = shallowRef<NetworkTypes.NetworkInstanceRunningInfo | undefined>(undefined)
const peerCount = ref(0)
const virtualIp = ref('')

const parsedInvite = computed(() => parseInvite(pastedInvite.value))

/// The meeting point. Without one, equal names and secrets produce two networks
/// that never intersect: the pair is a credential, not an address.
const sharedNodes = ref(loadSharedNodes())
const useSharedNode = ref(loadSharedNodesEnabled())
const sharedNodeOpen = ref(false)
/// A node the user typed in themselves, which wins over the shipped defaults.
const customNode = ref('')

const dialledNodes = computed(() =>
  useSharedNode.value ? pickSharedNodes(sharedNodes.value) : [],
)

/// A user's own node is assumed to forward: they run it, so it exists to connect
/// their devices. The shipped community nodes carry their measured kind.
const dialsCarrier = computed(() =>
  sharedNodes.value.some(node => carriesTraffic(node.relay)),
)

function relayLabel(kind: import('../composables/shared_nodes').RelayKind): string {
  switch (kind) {
    case 'relay':
      return t('home.relay_full')
    case 'relay_limited':
      return t('home.relay_limited')
    default:
      return t('home.relay_none')
  }
}

function relaySeverity(kind: import('../composables/shared_nodes').RelayKind) {
  switch (kind) {
    case 'relay':
      return 'success' as const
    case 'relay_limited':
      return 'warn' as const
    default:
      return 'danger' as const
  }
}

function setUseSharedNode(value: boolean) {
  useSharedNode.value = value
  saveSharedNodesEnabled(value)
}

function addCustomNode() {
  const url = normalizePeerUri(customNode.value)
  if (!url)
    return
  // A node the user runs is their own machine, so it is taken to forward
  // traffic; a community node's kind has to be measured, not assumed.
  if (!sharedNodes.value.some(node => node.url === url))
    sharedNodes.value = [{ url, label: t('home.shared_node_mine'), relay: 'relay', verified: false }, ...sharedNodes.value]
  saveSharedNodes(sharedNodes.value)
  customNode.value = ''
}

function removeSharedNode(url: string) {
  sharedNodes.value = sharedNodes.value.filter(node => node.url !== url)
  saveSharedNodes(sharedNodes.value)
}

function restoreSharedNodes() {
  sharedNodes.value = [...DEFAULT_SHARED_NODES]
  saveSharedNodes(sharedNodes.value)
}

const canSubmit = computed(() => {
  if (busy.value)
    return false
  if (mode.value === 'join')
    return looksLikeInvite(pastedInvite.value)
  return formName.value.trim().length > 0 && formSecret.value.length > 0
})

/// Take the joiner's name, secret and the sender's address out of the invite,
/// so the joiner never retypes what was already sent to them.
function useInvite() {
  const invite = parsedInvite.value
  if (!invite)
    return
  formName.value = invite.networkName
  formSecret.value = invite.networkSecret
  peerAddr.value = invite.address
}

async function submit() {
  if (!canSubmit.value)
    return
  failure.value = ''
  if (mode.value === 'join')
    useInvite()
  busy.value = true
  try {
    const cfg = NetworkTypes.DEFAULT_NETWORK_CONFIG()
    cfg.network_name = formName.value.trim()
    cfg.network_secret = formSecret.value
    // The friend's address, when known, is dialled alongside the shared nodes
    // rather than instead of them: a direct dial is the shorter path, and the
    // shared node still finds the other side when that address has gone stale.
    const peers: string[] = []
    const peer = peerAddr.value.trim()
    if (peer.length > 0)
      peers.push(normalizePeerUri(peer))
    peers.push(...dialledNodes.value)
    cfg.peer_urls = peers
    await props.api.save_config(cfg)
    await props.api.run_network(cfg, false)
    madeId.value = cfg.instance_id
    isJoin.value = mode.value === 'join'
    emit('created', cfg.instance_id)
    await refresh()
  }
  catch (e: unknown) {
    failure.value = describe(e)
    emit('error', failure.value)
  }
  finally {
    busy.value = false
  }
}

function describe(e: unknown): string {
  if (e instanceof Error)
    return e.message
  const data = (e as { response?: { data?: unknown } })?.response?.data
  return data ? JSON.stringify(data) : String(e)
}

let polling = false
async function refresh() {
  if (!props.api || !madeId.value || polling)
    return
  polling = true
  try {
    const info = await props.api.get_network_info(madeId.value)
    madeDetail.value = info
    peerCount.value = info?.peer_route_pairs?.length ?? 0
    const v4 = info?.my_node_info?.virtual_ipv4
    virtualIp.value = v4?.address ? Utils.ipv4ToString(v4.address) : ''
  }
  catch {
    // A network being torn down answers nothing; the card says so on its own.
  }
  finally {
    polling = false
  }
}

let timer: number | undefined
onUnmounted(() => {
  if (timer !== undefined)
    window.clearInterval(timer)
})

watch([madeId, () => props.api], () => {
  if (timer !== undefined)
    window.clearInterval(timer)
  timer = undefined
  if (!madeId.value || !props.api)
    return
  void refresh()
  timer = window.setInterval(() => void refresh(), 1500)
}, { immediate: true })

/// The port a peer should send to: the one TCP listener this node opened, since a
/// network without a reachable port cannot be met. 11010 when it reports none.
const listenPort = computed(() => {
  const listeners = (madeDetail.value?.my_node_info as any)?.listeners as
    { url?: string }[] | string[] | undefined
  for (const listener of listeners ?? []) {
    const url = typeof listener === 'string' ? listener : listener?.url
    const port = typeof url === 'string' ? Number(url.split(':').pop()) : Number.NaN
    if (Number.isFinite(port))
      return port
  }
  return 11010
})

/// The address to hand a friend, or '' while the public address is still unknown.
const ownAddr = computed(() => {
  const node = madeDetail.value?.my_node_info as any
  const publicIp = node?.ips?.public_ipv4
  const host = publicIp?.addr !== undefined
    ? Utils.ipv4ToString(publicIp)
    : ''
  if (!host)
    return ''
  return `tcp://${host}:${listenPort.value}`
})

/// What the friend needs: the shared pair and, when it is known, this device's
/// address. The address is the half the other person cannot guess.
const inviteText = computed(() =>
  buildInvite({
    networkName: formName.value.trim(),
    networkSecret: formSecret.value,
    address: ownAddr.value,
  }),
)

/// A joiner who has learnt its own address sends that one back, because the
/// person who handed out the invite still cannot see who accepted it.
const returnText = computed(() => ownAddr.value)

const copied = ref('')
async function copy(text: string, which: string) {
  if (!text)
    return
  try {
    await writeText(text)
    copied.value = which
    window.setTimeout(() => {
      if (copied.value === which)
        copied.value = ''
    }, 2000)
  }
  catch (e) {
    failure.value = describe(e)
    emit('error', failure.value)
  }
}

const modeOptions = computed(() => [
  { label: t('home.mode_create'), value: 'create' },
  { label: t('home.mode_join'), value: 'join' },
])
</script>

<template>
  <div class="flex flex-col gap-4 w-full max-w-md mx-auto p-4">
    <SelectButton
      v-model="mode" :options="modeOptions" option-label="label" option-value="value"
      :allow-empty="false" :disabled="busy"
    />

    <p class="text-sm text-surface-500 m-0">
      {{ mode === 'join' ? t('home.join_hint') : t('home.create_hint') }}
    </p>

    <!-- The joiner pastes once and the form fills itself: asking them to retype
         a name and secret that are already in the text invites a typo. -->
    <div v-if="mode === 'join'" class="flex flex-col gap-1">
      <label for="guided-invite">{{ t('home.invite_paste_label') }}</label>
      <textarea
        id="guided-invite" v-model="pastedInvite" rows="4"
        class="w-full rounded border border-surface-300 p-2 text-sm font-mono"
        :placeholder="t('home.invite_paste_placeholder')"
      />
      <small class="text-xs" :class="pastedInvite && !parsedInvite ? 'text-red-500' : 'text-surface-500'">
        {{ pastedInvite && !parsedInvite ? t('home.invite_paste_bad') : t('home.invite_paste_hint') }}
      </small>
    </div>

    <template v-if="mode === 'create'">
      <div class="flex flex-col gap-2">
        <label for="guided-network-name">{{ t('network_name') }}</label>
        <InputText id="guided-network-name" v-model="formName" autocomplete="off" />
      </div>

      <div class="flex flex-col gap-2">
        <label for="guided-network-secret">{{ t('network_secret') }}</label>
        <Password
          id="guided-network-secret" v-model="formSecret" toggle-mask :feedback="false" fluid
          autocomplete="off"
        />
      </div>

      <div class="flex flex-col gap-1">
        <label for="guided-peer-addr">{{ t('home.peer_addr_label') }}</label>
        <InputText id="guided-peer-addr" v-model="peerAddr" :placeholder="t('home.peer_addr_placeholder')" />
        <small class="text-xs text-surface-500">{{ t('home.peer_addr_hint') }}</small>
      </div>
    </template>

    <!-- What the invite was read as, shown so the joiner can see it landed
         before joining rather than finding out from a failed network. -->
    <div v-else-if="parsedInvite" class="flex flex-col gap-1 rounded bg-surface-100 p-3 text-sm">
      <div><span class="text-surface-500">{{ t('network_name') }}: </span>{{ parsedInvite.networkName }}</div>
      <div>
        <span class="text-surface-500">{{ t('network_secret') }}: </span>{{ '•'.repeat(
          Math.min(parsedInvite.networkSecret.length, 12)) }}
      </div>
      <div>
        <span class="text-surface-500">{{ t('home.invite_sender_addr') }}: </span>{{ parsedInvite.address
          ? displayPeerAddr(parsedInvite.address) : t('home.invite_sender_addr_unknown') }}
      </div>
    </div>

    <!-- The shared node is what makes a name and secret enough: each side dials
         one host both know, that host reports the addresses it sees, and the two
         then reach each other directly. -->
    <div class="flex flex-col gap-2 rounded-lg border border-surface-200 p-3">
      <div class="flex items-center justify-between gap-2">
        <span class="text-sm font-medium">{{ t('home.shared_node_title') }}</span>
        <Button
          :label="sharedNodeOpen ? t('home.shared_node_hide') : t('home.shared_node_manage')"
          icon="pi pi-cog" text size="small" @click="sharedNodeOpen = !sharedNodeOpen"
        />
      </div>

      <label class="flex items-center gap-2 text-sm">
        <input
          type="checkbox" :checked="useSharedNode" class="accent-primary"
          @change="setUseSharedNode(($event.target as HTMLInputElement).checked)"
        >
        <span>{{ t('home.shared_node_enable') }}</span>
      </label>

      <small class="text-xs text-surface-500">
        {{ useSharedNode
          ? t('home.shared_node_will_dial', { nodes: dialledNodes.join('、') || t('home.shared_node_none') })
          : t('home.shared_node_off_hint') }}
      </small>

      <!-- Discovery and carriage are different favours. Saying which one the
           chosen nodes give is the difference between "will connect" and
           "will look connected". -->
      <Message v-if="useSharedNode && !dialsCarrier" severity="warn" :closable="false">
        {{ t('home.shared_node_no_carrier') }}
      </Message>

      <template v-if="sharedNodeOpen">
        <div class="flex flex-col gap-2">
          <div v-for="node in sharedNodes" :key="node.url" class="flex flex-wrap items-center gap-2">
            <span class="text-sm">{{ node.label || node.url }}</span>
            <Tag :value="relayLabel(node.relay)" :severity="relaySeverity(node.relay)" />
          </div>
        </div>
        <small class="text-xs text-surface-500">{{ t('home.shared_node_relay_legend') }}</small>
        <small class="text-xs text-surface-500">{{ t('home.shared_node_caveat') }}</small>

        <div class="flex gap-2">
          <InputText v-model="customNode" :placeholder="t('home.shared_node_custom_placeholder')" class="flex-1" />
          <Button :label="t('home.shared_node_add')" icon="pi pi-plus" size="small" @click="addCustomNode" />
        </div>

        <div class="flex flex-wrap gap-1">
          <Button
            v-for="node in sharedNodes" :key="`rm-${node.url}`"
            :label="t('home.shared_node_remove', { host: node.url })"
            icon="pi pi-times" text size="small" severity="secondary" @click="removeSharedNode(node.url)"
          />
        </div>

        <Button
          :label="t('home.shared_node_restore')" icon="pi pi-refresh" text size="small"
          @click="restoreSharedNodes"
        />
      </template>
    </div>

    <Message v-if="failure" severity="error" :closable="false">
      {{ t('home.failed', { error: failure }) }}
    </Message>

    <Button
      :label="busy ? t('home.submitting') : (mode === 'join' ? t('home.submit_join') : t('home.submit_create'))"
      :icon="mode === 'join' ? 'pi pi-sign-in' : 'pi pi-arrow-right'" icon-pos="right" size="large" :loading="busy"
      :disabled="!canSubmit" @click="submit"
    />

    <!-- With a peer address or a received packet the card can report a connection.
         With neither, it says the two ends have no way to find each other, which
         is the truth: equal names are a credential, not a meeting point. -->
    <div v-if="madeId" class="flex flex-col gap-3 rounded-lg border border-surface-200 p-3">
      <div class="flex items-center gap-2">
        <Tag
          :value="peerCount > 0 ? t('home.connected') : t('home.not_connected')"
          :severity="peerCount > 0 ? 'success' : 'warn'"
        />
        <span v-if="virtualIp" class="text-sm">{{ t('home.virtual_ip') }}: {{ virtualIp }}</span>
      </div>

      <p v-if="peerCount > 0" class="text-sm text-surface-500 m-0">
        {{ t('home.peers_joined', { count: peerCount }) }}
      </p>

      <!-- The joiner answers first: its return address is the only thing that
           lets the side which wrote the invite stop waiting. -->
      <template v-if="isJoin">
        <template v-if="peerCount > 0">
          <small class="text-xs text-surface-500">{{ t('home.return_not_needed') }}</small>
        </template>
        <template v-else>
          <label class="text-sm font-medium">{{ t('home.return_label') }}</label>
          <pre
            v-if="returnText"
            class="text-sm whitespace-pre-wrap break-all m-0 rounded bg-surface-100 p-2"
          >{{ returnText }}</pre>
          <small v-else class="text-xs text-surface-500">{{ t('home.own_addr_unknown') }}</small>
          <small class="text-xs text-surface-500">{{ t('home.return_hint') }}</small>
          <Button
            v-if="returnText" :label="copied === 'return' ? t('home.copied') : t('home.copy_return')"
            icon="pi pi-copy" severity="secondary" @click="copy(returnText, 'return')"
          />
        </template>
      </template>

      <template v-else>
        <template v-if="peerCount === 0">
          <label class="text-sm font-medium">{{ t('home.own_addr_label') }}</label>
          <pre
            v-if="ownAddr"
            class="text-sm whitespace-pre-wrap break-all m-0 rounded bg-surface-100 p-2"
          >{{ displayPeerAddr(ownAddr)
          }}</pre>
          <small v-else class="text-xs text-surface-500">{{ t('home.own_addr_unknown') }}</small>
          <small class="text-xs text-surface-500">{{ t('home.how_to_connect') }}</small>
        </template>

        <template v-if="inviteText">
          <pre class="text-sm whitespace-pre-wrap break-all m-0 rounded bg-surface-100 p-2">{{ inviteText }}</pre>
          <Button
            :label="copied === 'invite' ? t('home.copied') : t('home.copy_invite')" icon="pi pi-copy"
            severity="secondary" @click="copy(inviteText, 'invite')"
          />
        </template>
      </template>

      <Button
        :label="t('home.details')" icon="pi pi-external-link" text size="small"
        @click="emit('details')"
      />
    </div>

    <!-- The way out when no shared node is reachable. Kept next to 高级设置
         because it is the fallback, not the everyday path. -->
    <Button
      :label="t('home.long_code_entry')" icon="pi pi-qrcode" outlined size="small"
      @click="emit('longcode', formSecret)"
    />

    <Button
      :label="t('advanced_settings')" icon="pi pi-chevron-down" text size="small"
      @click="emit('advanced')"
    />
  </div>
</template>
