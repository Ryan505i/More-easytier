<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Button, InputText, Message, Password, Tag } from 'primevue'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Api, NetworkTypes, Utils } from 'easytier-frontend-lib'

/**
 * The guided first screen: one card that creates a network, one that joins a
 * friend's, and a small view of whether anyone has arrived yet.
 *
 * A network needs a name and a secret and nothing else, but only if both sides
 * use the same pair -- so join repeats the two fields and accepts what create
 * produced, rather than making the reader work out what to retype.
 */
const props = defineProps<{ api: Api.RemoteClient }>()

const emit = defineEmits<{
  (e: 'created', instanceId: string): void
  (e: 'advanced'): void
  (e: 'details'): void
  (e: 'error', message: string): void
}>()

const { t } = useI18n()

type Tab = 'create' | 'join'
const tab = ref<Tab>('create')

const formName = ref('')
const formSecret = ref('')
const pastedInvite = ref('')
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
 * Read what a friend sent. The invite is two labelled lines, and the labels come
 * from this build's own translations, so a Chinese and an English phone agree
 * only on the text both of them can read. Anything else falls back to the first
 * two non-empty lines, which is what a bare name/secret pair looks like.
 */
function parseInvite(text: string): { name: string, secret: string } | undefined {
  const labels = {
    name: [t('home.invite_network_name'), t('network_name')],
    secret: [t('home.invite_network_secret'), t('network_secret')],
  }

  const lines = text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)

  const find = (candidates: string[]) => {
    for (const line of lines) {
      for (const label of candidates) {
        if (!label)
          continue
        const prefix = `${label}:`
        if (line.startsWith(prefix) || line.startsWith(`${label}：`))
          return line.slice(label.length + 1).trim()
      }
    }
    return undefined
  }

  const name = find(labels.name)
  const secret = find(labels.secret)
  if (name && secret)
    return { name, secret }
  if (lines.length >= 2)
    return { name: lines[0], secret: lines[1] }
  return undefined
}

function applyInvite() {
  const parsed = parseInvite(pastedInvite.value)
  if (!parsed) {
    failure.value = t('home.invite_parse_failed')
    return
  }
  formName.value = parsed.name
  formSecret.value = parsed.secret
  failure.value = ''
}

/**
 * Save, then run. The same call serves both tabs; the only difference between
 * creating and joining is which labels the person read, and both sides of a
 * network must hand the backend the same name and secret anyway.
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

/** What to send the friend: the two things both sides must match, labelled. */
const inviteText = computed(() => {
  if (!formName.value || !formSecret.value)
    return ''
  return [
    `${t('home.invite_network_name')}: ${formName.value.trim()}`,
    `${t('home.invite_network_secret')}: ${formSecret.value}`,
  ].join('\n')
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
    <!-- Two ways in: make one, or join the one a friend made. -->
    <div class="flex gap-2">
      <Button
        :label="t('home.tab_create')"
        :severity="tab === 'create' ? 'primary' : 'secondary'"
        :outlined="tab !== 'create'"
        class="flex-1"
        @click="tab = 'create'"
      />
      <Button
        :label="t('home.tab_join')"
        :severity="tab === 'join' ? 'primary' : 'secondary'"
        :outlined="tab !== 'join'"
        class="flex-1"
        @click="tab = 'join'"
      />
    </div>

    <p class="text-sm text-surface-500 m-0">
      {{ tab === 'create' ? t('home.create_hint') : t('home.join_hint') }}
    </p>

    <!-- Joining starts from what the friend sent; both paths then fill the same
         two fields, because those are what the two ends have to agree on. -->
    <template v-if="tab === 'join'">
      <textarea
        v-model="pastedInvite"
        class="w-full h-28 p-2 rounded border border-surface-300 font-mono text-sm"
        :placeholder="t('home.invite_placeholder')"
      />
      <Button
        :label="t('home.invite_manual')"
        icon="pi pi-arrow-down"
        severity="secondary"
        text
        size="small"
        @click="applyInvite"
      />
    </template>

    <div class="flex flex-col gap-2">
      <label for="guided-network-name">{{ t('network_name') }}</label>
      <InputText id="guided-network-name" v-model="formName" autocomplete="off" />
    </div>

    <div class="flex flex-col gap-2">
      <label for="guided-network-secret">{{ t('network_secret') }}</label>
      <Password id="guided-network-secret" v-model="formSecret" toggle-mask :feedback="false" fluid
        autocomplete="off" />
    </div>

    <Message v-if="failure" severity="error" :closable="false">{{ t('home.failed', { error: failure }) }}</Message>

    <Button
      :label="busy ? t('home.submitting') : (tab === 'create' ? t('home.submit_create') : t('home.submit_join'))"
      icon="pi pi-arrow-right"
      icon-pos="right"
      size="large"
      :loading="busy"
      :disabled="!canSubmit"
      @click="submit"
    />

    <!-- After a network exists the card reports on it, so whether a friend
         arrived is something the screen answers rather than something a person
         has to go and ask about. -->
    <div v-if="madeId" class="flex flex-col gap-3 rounded-lg border border-surface-200 p-3">
      <div class="flex items-center gap-2">
        <Tag :value="peerCount > 0 ? t('home.connected') : t('home.waiting_peer')"
          :severity="peerCount > 0 ? 'success' : 'info'" />
        <span v-if="virtualIp" class="text-sm">{{ t('home.virtual_ip') }}: {{ virtualIp }}</span>
      </div>

      <p class="text-sm text-surface-500 m-0">
        {{ peerCount > 0 ? t('home.peers_joined', { count: peerCount }) : t('home.waiting_peer') }}
      </p>

      <template v-if="inviteText">
        <pre class="text-sm whitespace-pre-wrap break-all m-0 rounded bg-surface-100 p-2">{{ inviteText }}</pre>
        <div class="flex gap-2">
          <Button :label="copied ? t('home.copied') : t('home.copy_invite')" icon="pi pi-copy"
            severity="secondary" class="flex-1" @click="copyInvite" />
          <Button :label="t('home.details')" icon="pi pi-external-link" class="flex-1"
            @click="emit('details')" />
        </div>
      </template>
    </div>

    <Button :label="t('advanced_settings')" icon="pi pi-chevron-down" text size="small"
      @click="emit('advanced')" />
  </div>
</template>
