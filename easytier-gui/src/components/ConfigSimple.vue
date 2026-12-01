<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Button, InputText, Message, Password, Tag } from 'primevue'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Api, NetworkTypes, Utils } from 'easytier-frontend-lib'

/**
 * The guided first screen: what a network needs, what it does not yet have, and
 * the one thing to send a friend.
 *
 * A name and a secret are what lets two nodes trust each other. They are not how
 * two nodes find each other: with no shared address, each keeps its network to
 * itself and the name is only a label. So the card asks for the friend's address
 * and, while it is missing, says plainly that nobody has joined -- rather than
 * waiting for a friend who cannot arrive.
 */
const props = defineProps<{ api: Api.RemoteClient }>()

const emit = defineEmits<{
  (e: 'created', instanceId: string): void
  (e: 'advanced'): void
  (e: 'details'): void
  (e: 'error', message: string): void
}>()

const { t } = useI18n()

const formName = ref('')
const formSecret = ref('')
/// Where the friend is reachable. Optional on purpose: it cannot always be known
/// before the two meet, and the card says what a missing address means instead of
/// pretending the network is waiting for someone.
const peerAddr = ref('')
const busy = ref(false)
const failure = ref('')

/// The instance this card made, kept so the card can report on it afterwards.
const madeId = ref<string | undefined>(undefined)
const madeDetail = shallowRef<NetworkTypes.NetworkInstanceRunningInfo | undefined>(undefined)
const peerCount = ref(0)
const virtualIp = ref('')

const canSubmit = computed(() =>
  formName.value.trim().length > 0 && formSecret.value.length > 0,
)

/**
 * Save, then run. `peerAddr` is the only optional field: when it is empty the
 * network is still created, and the card below says what that means.
 */
async function submit() {
  if (!canSubmit.value || busy.value)
    return
  busy.value = true
  failure.value = ''
  try {
    const cfg = NetworkTypes.DEFAULT_NETWORK_CONFIG()
    cfg.network_name = formName.value.trim()
    cfg.network_secret = formSecret.value
    const peer = peerAddr.value.trim()
    if (peer.length > 0)
      cfg.peer_urls = [peer]
    await props.api.save_config(cfg)
    await props.api.run_network(cfg, false)
    madeId.value = cfg.instance_id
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
    const port = typeof url === 'string' ? Number(url.split(':').pop()) : NaN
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
  return `${host}:${listenPort.value}`
})

/// What the friend needs: the shared pair and, when it is known, this device's
/// address. The address is the half the other person cannot guess.
const inviteText = computed(() => {
  const lines = [
    `${t('home.invite_network_name')}: ${formName.value.trim()}`,
    `${t('home.invite_network_secret')}: ${formSecret.value}`,
  ]
  if (ownAddr.value)
    lines.push(`${t('home.invite_own_addr')}: ${ownAddr.value}`)
  return lines.join('\n')
})

const copied = ref(false)
async function copyInvite() {
  if (!inviteText.value)
    return
  try {
    await writeText(inviteText.value)
    copied.value = true
    window.setTimeout(() => (copied.value = false), 2000)
  }
  catch (e) {
    failure.value = describe(e)
    emit('error', failure.value)
  }
}
</script>

<template>
  <div class="flex flex-col gap-4 w-full max-w-md mx-auto p-4">
    <p class="text-sm text-surface-500 m-0">
      {{ t('home.create_hint') }}
    </p>

    <div class="flex flex-col gap-2">
      <label for="guided-network-name">{{ t('network_name') }}</label>
      <InputText id="guided-network-name" v-model="formName" autocomplete="off" />
    </div>

    <div class="flex flex-col gap-2">
      <label for="guided-network-secret">{{ t('network_secret') }}</label>
      <Password id="guided-network-secret" v-model="formSecret" toggle-mask :feedback="false" fluid
        autocomplete="off" />
    </div>

    <div class="flex flex-col gap-1">
      <label for="guided-peer-addr">{{ t('home.peer_addr_label') }}</label>
      <InputText id="guided-peer-addr" v-model="peerAddr" :placeholder="t('home.peer_addr_placeholder')" />
      <small class="text-xs text-surface-500">{{ t('home.peer_addr_hint') }}</small>
    </div>

    <Message v-if="failure" severity="error" :closable="false">{{ t('home.failed', { error: failure }) }}</Message>

    <Button
      :label="busy ? t('home.submitting') : t('home.submit_create')"
      icon="pi pi-arrow-right"
      icon-pos="right"
      size="large"
      :loading="busy"
      :disabled="!canSubmit"
      @click="submit"
    />

    <!-- With a peer address or a received packet the card can report a connection.
         With neither, it says the two ends have no way to find each other, which
         is the truth: equal names are a credential, not a meeting point. -->
    <div v-if="madeId" class="flex flex-col gap-3 rounded-lg border border-surface-200 p-3">
      <div class="flex items-center gap-2">
        <Tag :value="peerCount > 0 ? t('home.connected') : t('home.not_connected')"
          :severity="peerCount > 0 ? 'success' : 'warn'" />
        <span v-if="virtualIp" class="text-sm">{{ t('home.virtual_ip') }}: {{ virtualIp }}</span>
      </div>

      <p v-if="peerCount > 0" class="text-sm text-surface-500 m-0">
        {{ t('home.peers_joined', { count: peerCount }) }}
      </p>

      <template v-else>
        <label class="text-sm font-medium">{{ t('home.own_addr_label') }}</label>
        <pre v-if="ownAddr"
          class="text-sm whitespace-pre-wrap break-all m-0 rounded bg-surface-100 p-2">{{ ownAddr }}</pre>
        <small v-else class="text-xs text-surface-500">{{ t('home.own_addr_unknown') }}</small>
        <small class="text-xs text-surface-500">{{ t('home.how_to_connect') }}</small>
      </template>

      <template v-if="inviteText">
        <pre class="text-sm whitespace-pre-wrap break-all m-0 rounded bg-surface-100 p-2">{{ inviteText }}</pre>
        <Button :label="copied ? t('home.copied') : t('home.copy_invite')" icon="pi pi-copy"
          severity="secondary" @click="copyInvite" />
      </template>

      <Button :label="t('home.details')" icon="pi pi-external-link" text size="small"
        @click="emit('details')" />
    </div>

    <Button :label="t('advanced_settings')" icon="pi pi-chevron-down" text size="small"
      @click="emit('advanced')" />
  </div>
</template>
