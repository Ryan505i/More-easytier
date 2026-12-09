<script setup lang="ts">
import type { Api } from 'easytier-frontend-lib'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Button, InputText, Message, Password, Tag } from 'primevue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  countdown,
  DEFAULT_DELAY_SECS,
  isUsable,
  localInputToEpochMs,
  localInputValue,
  type LongCodeFacts,
  makeLongCode,
  probePublicAddr,
  punchLongCode,
  type PunchWhen,
  readLongCode,
} from '../composables/long_code'

/**
 * The long code page: the way two nodes meet with no third party at all.
 *
 * Everything needed to make a code lives on this page. It used to borrow the
 * network secret and the address from a network the user had already created,
 * which put the cart before the horse: a code exists precisely so two devices
 * can meet *before* either has a working network. Requiring one first meant the
 * fallback path was only reachable after the path it replaces already worked.
 *
 * The probe is therefore standalone. It asks a STUN server what address it saw,
 * with no instance running.
 */
const props = defineProps<{
  /// A secret to start with, when the caller happens to have one.
  secret?: string
  /// Used only to name the instance that sends the punch packets.
  api?: Api.RemoteClient
  preferredInstanceId?: string
}>()

const emit = defineEmits<{ (e: 'back'): void }>()

const { t } = useI18n()

/// The exchange is three steps, numbered because the order matters: making a
/// code, hearing back, then punching. Two flat tabs hid that both sides send one.
const step = ref(1)

const stepLabels = computed(() => [
  t('home.long_code_step_make'),
  t('home.long_code_step_reply'),
  t('home.long_code_step_punch'),
])

const stepHint = computed(() => {
  switch (step.value) {
    case 1:
      return t('home.long_code_hint_make')
    case 2:
      return t('home.long_code_hint_reply')
    default:
      return t('home.long_code_hint_punch')
  }
})

/// Typed here, not borrowed from a network. Optional on purpose: a code without
/// a signature is a plain address anyone can read, which is fine for a quick
/// hand-off between two people who trust the channel they are using.
const secret = ref(props.secret ?? '')
const useSecret = ref(!!props.secret)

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
const parsed = ref<LongCodeFacts | undefined>(undefined)

/// Advance only when the previous step produced what the next one needs.
function canAdvance(n: number): boolean {
  if (n === 2)
    return !!made.value
  if (n === 3)
    return !!parsed.value
  return true
}

function goStep(n: number) {
  if (n < step.value || canAdvance(n))
    step.value = n
}
const pastedCode = ref('')
const punching = ref(false)
/// undefined until a punch has been attempted, so a first click is not an error.
const punched = ref<boolean | undefined>(undefined)
const busy = ref(false)
const failure = ref('')
const copied = ref('')
const probing = ref(false)
const probeNote = ref('')

/// The secret actually used to sign or read a code.
///
/// Empty when the user turned the secret off, which is a real choice rather than
/// a missing value: an unsigned code still names an address and an instant, it
/// just does not prove the sender is a member.
const effectiveSecret = computed(() => (useSecret.value ? secret.value : ''))

/// The instance that will send the punch packets, found from whatever is running.
const instanceId = ref(props.preferredInstanceId ?? '')

/// Read this device's public address with no network running.
async function probe() {
  probing.value = true
  probeNote.value = ''
  try {
    const found = await probePublicAddr()
    if (found)
      publicIp.value = found
    else
      probeNote.value = t('home.long_code_probe_failed')
  }
  catch {
    probeNote.value = t('home.long_code_probe_failed')
  }
  finally {
    probing.value = false
  }
}

/// Remember which instance should punch, so the user does not have to know it.
async function findInstance() {
  if (instanceId.value || !props.api)
    return
  try {
    const listed = await props.api.list_network_instance_ids()
    const first = (listed.running_inst_ids ?? [])[0]
    if (first)
      instanceId.value = String(first)
  }
  catch {
    // No instance is not an error here: reading a code works without one.
  }
  if (props.preferredInstanceId)
    instanceId.value = props.preferredInstanceId
}

onMounted(() => {
  void probe()
  void findInstance()
})

/// A code is only honoured close to its instant, so the page says how long is
/// left rather than leaving a dead code on screen looking fine.
const now = ref(Date.now())
let ticker: number | undefined
onUnmounted(() => {
  if (ticker !== undefined)
    window.clearInterval(ticker)
})

const remaining = computed(() => {
  const target = made.value ?? parsed.value
  if (!target)
    return ''
  return countdown(target.punch_at_ms, now.value)
})

const madeUsable = computed(() =>
  made.value ? isUsable(made.value.punch_at_ms, now.value) : false,
)

const parsedUsable = computed(() =>
  parsed.value ? isUsable(parsed.value.punch_at_ms, now.value) : false,
)

function startTicker() {
  if (ticker !== undefined)
    window.clearInterval(ticker)
  now.value = Date.now()
  ticker = window.setInterval(() => {
    now.value = Date.now()
  }, 1000)
}

async function show() {
  if (!publicIp.value.trim()) {
    failure.value = t('home.long_code_need_ip')
    return
  }
  if (useSecret.value && !secret.value) {
    // Signing needs a key; asking for one here beats making a code that cannot
    // be read by the other side.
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
      secret: effectiveSecret.value,
      publicIp: publicIp.value.trim(),
      port: Number(port.value) || 11010,
      privateIp: privateIp.value.trim() || undefined,
      when,
    })
    startTicker()
    step.value = 2
  }
  catch (e: unknown) {
    failure.value = String(e)
  }
  finally {
    busy.value = false
  }
}

async function parse() {
  if (!pastedCode.value.trim())
    return
  busy.value = true
  failure.value = ''
  try {
    parsed.value = await readLongCode(pastedCode.value.trim(), effectiveSecret.value)
    startTicker()
    step.value = 3
  }
  catch (e: unknown) {
    failure.value = String(e)
    parsed.value = undefined
  }
  finally {
    busy.value = false
  }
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
    punched.value = await punchLongCode(
      instanceId.value.trim(),
      pastedCode.value.trim(),
      effectiveSecret.value,
    )
  }
  catch (e: unknown) {
    failure.value = String(e)
  }
  finally {
    busy.value = false
    punching.value = false
  }
}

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
    failure.value = String(e)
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

    <!-- The exchange has an order, so it is presented as one. Two flat tabs left
         the user to work out that both sides must send a code; the second step
         only makes sense after the first, and the third needs both. -->
    <div class="flex flex-col gap-2">
      <div class="flex items-center gap-1">
        <span
          v-for="(label, n) in stepLabels" :key="n" class="flex items-center gap-1"
        >
          <button
            type="button"
            class="px-2 py-1 rounded text-xs transition-colors cursor-pointer"
            :class="step === n + 1
              ? 'bg-primary text-primary-contrast font-medium'
              : (step > n + 1 ? 'bg-green-100 text-green-700' : 'bg-surface-100 text-surface-400')"
            @click="goStep(n + 1)"
          >
            {{ n + 1 }}. {{ label }}
          </button>
          <span v-if="n < stepLabels.length - 1" class="text-surface-300 text-xs">›</span>
        </span>
      </div>
      <small class="text-xs text-surface-500">{{ stepHint }}</small>
    </div>

    <!-- Step 1: this side says where it is and when to send. -->
    <template v-if="step === 1">
      <!-- The secret is typed here rather than borrowed from a network that had
           to be created first. Turning it off makes an unsigned code: still a
           usable address and instant, just not proof of membership. -->
      <div class="flex flex-col gap-2">
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox" :checked="useSecret" class="accent-primary"
            @change="useSecret = ($event.target as HTMLInputElement).checked"
          >
          <span>{{ t('home.long_code_use_secret') }}</span>
        </label>
        <Password
          v-if="useSecret" id="lc-secret" v-model="secret" toggle-mask :feedback="false" fluid
          autocomplete="off" :placeholder="t('home.long_code_secret_ph')"
        />
        <small class="text-xs text-surface-500">
          {{ useSecret ? t('home.long_code_secret_hint') : t('home.long_code_no_secret_hint') }}
        </small>
      </div>

      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <label for="lc-public">{{ t('home.long_code_public_ip') }}</label>
          <Button
            :label="t('home.long_code_probe')" icon="pi pi-refresh" text size="small"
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
          :label="copied === 'code' ? t('home.copied') : t('home.copy_long_code')" icon="pi pi-copy"
          severity="secondary" @click="copy(made.text, 'code')"
        />
      </div>
    </template>

    <!-- Steps 2 and 3: the peer's code arrives, and both sides punch. -->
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
        <!-- The instance is found automatically; it is shown only when that
             failed, because a punch cannot be sent without a network. -->
        <div v-if="!instanceId" class="flex flex-col gap-1">
          <label for="lc-instance">{{ t('home.long_code_instance') }}</label>
          <InputText id="lc-instance" v-model="instanceId" :placeholder="t('home.long_code_instance_ph')" />
          <small class="text-xs text-surface-500">{{ t('home.long_code_instance_hint') }}</small>
        </div>
        <small v-else class="text-xs text-surface-500">{{ t('home.long_code_instance_found') }}</small>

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
