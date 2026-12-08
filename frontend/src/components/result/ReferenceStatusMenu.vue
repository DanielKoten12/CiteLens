<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { Check, ChevronDown, LoaderCircle } from "lucide-vue-next";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "reka-ui";
import {
  hexToRgba,
  REVIEW_STATUS_OPTIONS,
  STATUS_META,
  statusMetaFor,
} from "@/lib/referenceStatus";
import type { FindingStatus, ReviewableFindingStatus } from "@/types/api";

const props = withDefaults(
  defineProps<{
    status: FindingStatus;
    disabled?: boolean;
    loading?: boolean;
  }>(),
  {
    disabled: false,
    loading: false,
  },
);

const emit = defineEmits<{
  select: [status: ReviewableFindingStatus];
}>();

const open = shallowRef(false);

const activeMeta = computed(() => statusMetaFor(props.status));
const isInteractive = computed(() => !props.disabled && !props.loading);
const triggerStyle = computed(() => ({
  backgroundColor: activeMeta.value.bg,
  color: activeMeta.value.fg,
  "--status-ring": hexToRgba(activeMeta.value.fg, 0.25),
}));

function handleSelect(nextStatus: ReviewableFindingStatus) {
  open.value = false;
  if (!isInteractive.value || nextStatus === props.status) return;
  emit("select", nextStatus);
}
</script>

<template>
  <DropdownMenuRoot v-model:open="open">
    <DropdownMenuTrigger as-child :disabled="!isInteractive">
      <button
        type="button"
        class="status-trigger flex-shrink-0 inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full disabled:opacity-65 disabled:cursor-not-allowed"
        :class="{ 'is-open': open }"
        :style="triggerStyle"
        :aria-busy="loading"
        :title="
          disabled
            ? 'Status belum dapat diubah saat analisis berjalan'
            : 'Klik untuk mengubah status referensi'
        "
        @click.stop
      >
        <span>{{ activeMeta.label }}</span>
        <LoaderCircle v-if="loading" class="w-3 h-3 animate-spin" aria-hidden="true" />
        <ChevronDown
          v-else
          class="status-trigger-chevron w-3 h-3"
          :class="{ 'rotate-180': open }"
          aria-hidden="true"
        />
      </button>
    </DropdownMenuTrigger>

    <DropdownMenuPortal>
      <DropdownMenuContent
        align="end"
        :side-offset="8"
        :collision-padding="12"
        class="ref-status-menu relative z-50 w-[16.5rem] max-w-[calc(100vw-1.5rem)] rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground outline-none"
      >
        <DropdownMenuLabel class="ref-status-menu-label px-2.5 pt-1.5 pb-1 text-[10px] font-bold tracking-[0.06em] uppercase">
          Ubah Status Referensi
        </DropdownMenuLabel>
        <DropdownMenuSeparator class="ref-status-menu-separator mx-1 my-1 h-px" />

        <div class="flex flex-col gap-0.5">
          <DropdownMenuItem
            v-for="(option, index) in REVIEW_STATUS_OPTIONS"
            :key="option.value"
            class="ref-status-menu-item flex items-start justify-between gap-2.5 rounded-xl px-2.5 py-2 text-left outline-none cursor-pointer"
            :data-active="option.value === status ? 'true' : undefined"
            :style="{ '--item-index': index }"
            @select="handleSelect(option.value)"
          >
            <div class="flex items-start gap-2.5 min-w-0">
              <span
                class="ref-status-dot mt-1 w-2.5 h-2.5 rounded-full flex-shrink-0"
                :style="{
                  backgroundColor: STATUS_META[option.bucket].fg,
                  boxShadow: `0 0 0 3px ${hexToRgba(STATUS_META[option.bucket].fg, 0.16)}`,
                }"
                aria-hidden="true"
              />
              <div class="min-w-0">
                <p class="ref-status-menu-item-title text-xs font-bold leading-snug">
                  {{ option.label }}
                </p>
                <p class="ref-status-menu-item-desc text-[11px] leading-snug mt-0.5">
                  {{ option.description }}
                </p>
              </div>
            </div>

            <Check
              v-if="option.value === status"
              class="w-3.5 h-3.5 mt-0.5 flex-shrink-0"
              :style="{ color: STATUS_META[option.bucket].fg }"
              aria-hidden="true"
            />
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

<style scoped>
.status-trigger {
  cursor: pointer;
  transition:
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1),
    filter 0.18s ease,
    box-shadow 0.2s ease;
}

.status-trigger:hover:not(:disabled) {
  filter: brightness(0.95);
}

.status-trigger:active:not(:disabled) {
  transform: scale(0.96);
}

.status-trigger.is-open {
  box-shadow: 0 0 0 3px var(--status-ring);
}

.status-trigger:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 2px;
}

.status-trigger-chevron {
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

@media (prefers-reduced-motion: reduce) {
  .status-trigger,
  .status-trigger-chevron {
    transition: none;
  }
}
</style>

<style>
/*
 * Unscoped because DropdownMenuPortal teleports DropdownMenuContent to <body>
 * and Reka UI's PopperContent wrapper does not forward Vue's scoped data-v-*
 * attribute onto the content element itself. Using @keyframes on data-state
 * lets Reka UI's Presence wait for animationend before unmounting on close.
 */
.ref-status-menu {
  background-color: var(--popover);
  color: var(--popover-foreground);
  border-color: var(--border);
  box-shadow:
    0 14px 34px -8px rgba(15, 22, 41, 0.16),
    0 4px 12px -4px rgba(15, 22, 41, 0.08),
    0 0 0 1px rgba(15, 22, 41, 0.03);
  transform-origin: var(
    --reka-dropdown-menu-content-transform-origin,
    var(--reka-popper-transform-origin, top right)
  );
  will-change: transform, opacity;
}

.dark .ref-status-menu {
  box-shadow:
    0 16px 38px -8px rgba(0, 0, 0, 0.55),
    0 4px 12px -4px rgba(0, 0, 0, 0.35);
}

.ref-status-menu[data-state="open"] {
  animation: refStatusMenuInBottom 0.22s cubic-bezier(0.16, 1, 0.3, 1) forwards;
}

.ref-status-menu[data-state="open"][data-side="top"] {
  animation-name: refStatusMenuInTop;
}

.ref-status-menu[data-state="closed"] {
  animation: refStatusMenuOutBottom 0.14s cubic-bezier(0.4, 0, 1, 1) forwards;
}

.ref-status-menu[data-state="closed"][data-side="top"] {
  animation-name: refStatusMenuOutTop;
}

.ref-status-menu[data-state="open"] .ref-status-menu-item {
  animation: refStatusItemIn 0.24s cubic-bezier(0.16, 1, 0.3, 1) backwards;
  animation-delay: calc(var(--item-index, 0) * 28ms + 25ms);
}

.ref-status-menu-label {
  color: var(--muted-foreground);
}

.ref-status-menu-separator {
  background-color: var(--border);
}

.ref-status-menu-item {
  border: 1px solid transparent;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
}

.ref-status-menu-item[data-highlighted],
.ref-status-menu-item:hover {
  background-color: var(--muted);
}

.ref-status-menu-item:active {
  transform: scale(0.985);
}

.ref-status-menu-item[data-active="true"] {
  background-color: var(--secondary);
  border-color: var(--border);
}

.ref-status-menu-item[data-active="true"][data-highlighted],
.ref-status-menu-item[data-active="true"]:hover {
  background-color: var(--secondary);
}

.ref-status-dot {
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.ref-status-menu-item:hover .ref-status-dot,
.ref-status-menu-item[data-highlighted] .ref-status-dot {
  transform: scale(1.15);
}

.ref-status-menu-item-title {
  color: var(--foreground);
}

.ref-status-menu-item-desc {
  color: var(--muted-foreground);
}

@keyframes refStatusMenuInBottom {
  from {
    opacity: 0;
    transform: translateY(-6px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes refStatusMenuInTop {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes refStatusMenuOutBottom {
  from {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  to {
    opacity: 0;
    transform: translateY(-4px) scale(0.97);
  }
}

@keyframes refStatusMenuOutTop {
  from {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  to {
    opacity: 0;
    transform: translateY(4px) scale(0.97);
  }
}

@keyframes refStatusItemIn {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .ref-status-menu[data-state="open"],
  .ref-status-menu[data-state="closed"],
  .ref-status-menu[data-state="open"] .ref-status-menu-item {
    animation: none;
  }

  .ref-status-menu-item,
  .ref-status-dot {
    transition: none;
  }
}
</style>
