<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { NetworkTypes } from 'easytier-frontend-lib'
import { natKindName } from '~/composables/home'

const props = defineProps<{
  stunInfo?: NetworkTypes.StunInfo
  peerCount: number
}>()

const { t } = useI18n()

const kind = computed(() => natKindName(props.stunInfo?.udp_nat_type))

const text = computed(() => {
  if (props.peerCount > 0)
    return t('home.hint_punching')
  if (kind.value === 'symmetric')
    return t('home.hint_nat_symmetric')
  if (kind.value === 'unknown')
    return t('home.hint_nat_unknown')
  return t('home.hint_invite')
})
</script>

<template>
  <div>{{ text }}</div>
</template>
