<script setup lang="ts">
import type { Api } from 'easytier-frontend-lib'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Button, InputText, Message, Tag } from 'primevue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  countdown,
  DEFAULT_DELAY_SECS,
  isUsable,
  localInputToEpochMs,
  localInputValue,
  type LongCodeFacts,
  makeLongCode,
  punchLongCode,
  type PunchWhen,
  readLongCode,
} from '../composables/long_code'
import { describesThisDevice, probeBestEndpoint } from '../composables/own_endpoint'

/**
 * The long code page: the way two nodes meet with no third party at all.
 *
 * The guided card dials a shared node, which is somebody else's machine. When
 * that is gone -- or when both phones sit behind a carrier NAT that a shared
 * node cannot route through -- a code is the remaining path: each side states
 * where it is and when to send, the text goes over any chat app, and both send
 * at that instant. Nothing but the two people is involved.
 */
const props = defineProps<{
  secret: string
  /// Used to read this device's own address. Without it the fields stay manual.
  api?: Api.RemoteClient
  /// The instance the user just made, tried first when probing.
  preferredInstanceId?: string
}>()

const emit = defineEmits<{ (e: 'back'): void }>()

const { t } = useI18n()

type Mode = 'show' | 'parse'
const mode = ref<Mode>('show')

/// What this device reports about itself, filled from the running instance when
/// the page opens. Editable because a code is only useful with a true address,
/// and the probe can be wrong or absent when no shared node is reachable.
const publicIp = ref('')
const port = ref('11010')
const privateIp = ref('')
const delaySecs = ref(DEFAULT_DELAY_SECS)

/// Whether the instant is a countdown or a clock time. A countdown fails when
/// the code is copied slowly -- by the time it arrives the window has shut --
/// so a clock time is offered for anyone arranging a meeting in advance.
const useAbsolute = ref(false)
const absoluteAt = ref(localInputValue(Date.now() + DEFAULT_DELAY_SECS * 1000))

const made = ref<LongCodeFacts | undefined>(undefined)
const pastedCode = ref('')
/// The instance to punch on. A code describes an address, but packets must come
/// from a running network, so this needs one to exist already.
const instanceId = ref('')
const punching = ref(false)
/// Whether this device's own address has been read from the running network.
const probing = ref(false)
/// Why the probe found nothing, so the page can say it rather than stay blank.
const probeNote = ref('')

/// Read where this device is reachable, so a code does not need it typed in.
///
/// The values already exist inside the core; asking for them by hand is how a
/// code ends up pointing at a typo, and the guided card does not show them at all.
async function probe() {
  if (!props.api)
    return
  probing.value = true
  probeNote.value = ''
  try {
    const probed = await probeBestEndpoint(props.api, props.preferredInstanceId)
    if (!probed) {
      probeNote.value = t('home.long_code_probe_none')
      return
    }
    instanceId.value = probed.instanceId
    port.value = String(probed.port)
    if (probed.privateIp)
      privateIp.value = probed.privateIp
    if (describesThisDevice(probed)) {
      publicIp.value = probed.publicIp
    }
    else {
      // The instance answered but no STUN server has replied yet; the address
      // field stays empty rather than being filled with 0.0.0.0.
      probeNote.value = t('home.long_code_probe_pending')
    }
  }
  catch {
    probeNote.value = t('home.long_code_probe_failed')
  }
  finally {
    probing.value = false
  }
}

onMounted(() => {
  void probe()
})
/// undefined until a punch has been attempted, so a first click is not an error.
const punched = ref<boolean | undefined>(undefined)
const parsed = ref<LongCodeFacts | undefined>(undefined)
const busy = ref(false)
const failure = ref('')
const copied = ref(false)

/// A code is only honoured close to its instant, so the page says how long is
/// left rather than leaving a dead code on screen looking fine.
const now = ref(Date.now())
let ticker: number | undefined
onUnmounted(() => {
  if (ticker !== undefined)
    window.clearInterval(ticker)
})

watch([made, parsed], ([fresh, read]) => {
  if (ticker !== undefined)
    window.clearInterval(ticker)
  ticker = undefined
  const target = fresh ?? read
  if (!target)
    return
  now.value = Date.now()
  ticker = window.setInterval(() => {
    now.value = Date.now()
  }, 1000)
}, { immediate: true })

const remaining = computed(() =>
  made.value ? countdown(made.value.punch_at_ms, now.value) : '',
)

const madeUsable = computed(() =>
  made.value ? isUsable(made.value.punch_at_ms, now.value) : false,
)

const parsedUsable = computed(() =>
  parsed.value ? isUsable(parsed.value.punch_at_ms, now.value) : false,
)

async function show() {
  if (!publicIp.value.trim()) {
    failure.value = t('home.long_code_need_ip')
    return
  }
  if (!props.secret) {
    // A code is signed with the network secret, so it cannot be made without one.
    failure.value = t('home.long_code_need_secret')
    return
  }
  let when: PunchWhen
  if (useAbsolute.value) {
    const epochMs = localInputToEpochMs(absoluteAt.value)
    if (epochMs === undefined) {
      failure.value = t('home.long_code_bad_time')
      return
    }
    when = { kind: 'absolute', epochMs }
  }
  else {
    when = { kind: 'delay', seconds: delaySecs.value }
  }
  busy.value = true
  failure.value = ''
  try {
    made.value = await makeLongCode({
      secret: props.secret,
      publicIp: publicIp.value.trim(),
      port: Number(port.value) || 11010,
      privateIp: privateIp.value.trim() || undefined,
      when,
    })
  }
  catch (e: unknown) {
    failure.value = String(e)
  }
  finally {
    busy.value = false
  }
}

async function parse() {
  if (!pastedCode.value.trim()) {
    return
  }
  busy.value = true
  failure.value = ''
  try {
    parsed.value = await readLongCode(pastedCode.value.trim(), props.secret)
  }
  catch (e: unknown) {
    failure.value = String(e)
    parsed.value = undefined
  }
  finally {
    busy.value = false
  }
}

async function copy(text: string) {
  if (!text)
    return
  await writeText(text)
  copied.value = true
  window.setTimeout(() => (copied.value = false), 2000)
}

/// Punch at the address in the parsed code. This is the step that actually
/// connects: reading a code sends nothing, and a code only helps if both sides
/// send during the same window.
async function punch() {
  if (!parsed.value || !instanceId.value.trim())
    return
  busy.value = true
  failure.value = ''
  punching.value = true
  try {
    punched.value = await punchLongCode(instanceId.value.trim(), pastedCode.value.trim(), props.secret)
  }
  catch (e: unknown) {
    failure.value = String(e)
  }
  finally {
    busy.value = false
    punching.value = false
  }
}

const delayOptions = [60, 90, 120, 180]
</script>

<template>
  <div class="flex flex-col gap-4 w-full max-w-md mx-auto p-4">
    <Button
      :label="t('home.long_code_back')" icon="pi pi-arrow-left" text size="small"
      class="self-start" @click="emit('back')"
    />

    <p class="text-sm text-surface-500 m-0">
      {{ t('home.long_code_intro') }}
    </p>

    <div class="flex gap-2">
      <Button
        :label="t('home.long_code_tab_show')" icon="pi pi-qrcode" size="small"
        :severity="mode === 'show' ? undefined : 'secondary'" @click="mode = 'show'"
      />
      <Button
        :label="t('home.long_code_tab_parse')" icon="pi pi-sign-in" size="small"
        :severity="mode === 'parse' ? undefined : 'secondary'" @click="mode = 'parse'"
      />
    </div>

    <!-- Making a code: this side says where it is and when to send. -->
    <template v-if="mode === 'show'">
      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <label for="lc-public">{{ t('home.long_code_public_ip') }}</label>
          <Button
            v-if="props.api" :label="t('home.long_code_probe')" icon="pi pi-refresh" text size="small"
            :loading="probing" @click="probe"
          />
        </div>
        <InputText id="lc-public" v-model="publicIp" :placeholder="t('home.long_code_public_ip_ph')" />
        <small v-if="probeNote" class="text-xs text-amber-600">{{ probeNote }}</small>
        <small v-else class="text-xs text-surface-500">{{ t('home.long_code_public_ip_hint') }}</small>
      </div>

      <div class="flex flex-col gap-2">
        <label for="lc-port">{{ t('home.long_code_port') }}</label>
        <InputText id="lc-port" v-model="port" />
      </div>

      <div class="flex flex-col gap-2">
        <label for="lc-private">{{ t('home.long_code_private_ip') }}</label>
        <InputText id="lc-private" v-model="privateIp" :placeholder="t('home.long_code_private_ip_ph')" />
        <small class="text-xs text-surface-500">{{ t('home.long_code_private_ip_hint') }}</small>
      </div>

      <div class="flex flex-col gap-2">
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox" :checked="useAbsolute" class="accent-primary"
            @change="useAbsolute = ($event.target as HTMLInputElement).checked"
          >
          <span>{{ t('home.long_code_absolute_toggle') }}</span>
        </label>

        <!-- A countdown starts when the code is written, so a slow copy ruins it;
             a clock time means the same moment no matter when it is read. -->
        <div v-if="!useAbsolute" class="flex flex-col gap-2">
          <div class="flex gap-2">
            <Button
              v-for="secs in delayOptions" :key="secs" :label="t('home.long_code_secs', { n: secs })"
              size="small" :severity="delaySecs === secs ? undefined : 'secondary'" @click="delaySecs = secs"
            />
          </div>
          <small class="text-xs text-surface-500">{{ t('home.long_code_delay_hint') }}</small>
        </div>

        <div v-else class="flex flex-col gap-2">
          <input
            v-model="absoluteAt" type="datetime-local"
            class="w-full rounded border border-surface-300 p-2 text-sm"
          >
          <small class="text-xs text-surface-500">{{ t('home.long_code_absolute_hint') }}</small>
        </div>
      </div>

      <Button
        :label="busy ? t('home.submitting') : t('home.long_code_make')" icon="pi pi-bolt"
        :loading="busy" @click="show"
      />

      <div v-if="made" class="flex flex-col gap-2 rounded-lg border border-surface-200 p-3">
        <pre class="text-sm whitespace-pre-wrap break-all m-0 rounded bg-surface-100 p-2">{{ made.text }}</pre>
        <div class="flex items-center gap-2">
          <Tag
            :value="madeUsable ? t('home.long_code_left', { left: remaining }) : t('home.long_code_expired')"
            :severity="madeUsable ? 'success' : 'danger'"
          />
        </div>
        <small class="text-xs text-surface-500">{{ t('home.long_code_time_hint') }}</small>
        <Button
          :label="copied ? t('home.copied') : t('home.copy_long_code')" icon="pi pi-copy"
          severity="secondary" @click="copy(made.text)"
        />
      </div>
    </template>

    <!-- Reading one: the peer states where they are; this side only learns it. -->
    <template v-else>
      <div class="flex flex-col gap-1">
        <label for="lc-paste">{{ t('home.long_code_paste') }}</label>
        <textarea
          id="lc-paste" v-model="pastedCode" rows="4"
          class="w-full rounded border border-surface-300 p-2 text-sm font-mono"
          :placeholder="t('home.long_code_paste_ph')"
        />
      </div>

      <Button
        :label="busy ? t('home.submitting') : t('home.long_code_read')" icon="pi pi-eye"
        :loading="busy" :disabled="!pastedCode.trim()" @click="parse"
      />

      <div v-if="parsed" class="flex flex-col gap-2 rounded-lg border border-surface-200 p-3">
        <Tag
          :value="parsedUsable ? t('home.long_code_left', { left: remaining }) : t('home.long_code_expired')"
          :severity="parsedUsable ? 'success' : 'danger'"
        />
        <div class="text-sm">
          <span class="text-surface-500">{{ t('home.long_code_peer_public') }}: </span>{{ parsed.public_addr }}
        </div>
        <div v-if="parsed.private_addr" class="text-sm">
          <span class="text-surface-500">{{ t('home.long_code_peer_private') }}: </span>{{ parsed.private_addr }}
        </div>
        <div class="flex flex-col gap-1">
          <label for="lc-instance">{{ t('home.long_code_instance') }}</label>
          <InputText id="lc-instance" v-model="instanceId" :placeholder="t('home.long_code_instance_ph')" />
          <small class="text-xs text-surface-500">{{ t('home.long_code_instance_hint') }}</small>
        </div>

        <Button
          :label="punching ? t('home.long_code_punching') : t('home.long_code_punch')"
          icon="pi pi-bolt" :loading="punching" :disabled="!instanceId.trim() || punching" @click="punch"
        />
        <small v-if="punched" class="text-xs text-green-600">{{ t('home.long_code_punched') }}</small>
        <small v-else-if="punched === false" class="text-xs text-red-500">{{ t('home.long_code_punch_failed') }}</small>
        <small class="text-xs text-surface-500">{{ t('home.long_code_parse_hint') }}</small>
      </div>
    </template>

    <Message v-if="failure" severity="error" :closable="false">
      {{ failure }}
    </Message>
  </div>
</template>
