<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useLocaleStore } from "../../stores/locale";
import type { ThreadEngine } from "../../thread/store";
import type { RpcRouting } from "../../thread/transport";
import UiButton from "../UiButton.vue";
import {
  OFFICIAL_CHANNEL_PACKAGES,
  officialChannelInstalled,
  officialChannelSpec,
  type MarketCatalogEntry,
} from "../../settings/channel-status-view";

/**
 * 发现与安装 (IM-031): official channel packages only, through the one
 * existing market path. The catalog is the sole source of the npm spec;
 * a channel whose package the catalog did not return gets a read-only row
 * and no install button. Installs request `{kind:"npm", spec, enable:
 * false}` — the package lands on the target machine disabled; enabling
 * stays a separate, permission-confirmed act. A package the catalog
 * already reports installed is never offered a second install, and an
 * in-flight install shows busy state only (the market RPC has no cancel,
 * so no fake cancel renders).
 */
const props = defineProps<{
  store: ThreadEngine;
  instanceId?: string;
  relay?: boolean;
  /** Focus/scroll target from a channels-segment "去发现与安装" jump. */
  focusType?: string;
}>();
const emit = defineEmits<{ installed: [channelType: string] }>();
const locale = useLocaleStore();
const zh = computed(() => locale.locale.startsWith("zh"));

const copy = computed(() => ({
  title: zh.value ? "发现与安装" : "Discover & install",
  hint: zh.value
    ? "官方消息渠道包。安装只把包放到所选机器上并保持停用，不会自动启用、不配置账号。"
    : "Official message channel packages. Installing only places the package on the picked machine, disabled — it never enables or configures an account.",
  loading: zh.value ? "加载中…" : "Loading…",
  failed: zh.value ? "无法加载可安装的官方渠道包。" : "Could not load official channel packages.",
  retry: zh.value ? "重试" : "Retry",
  refresh: zh.value ? "刷新" : "Refresh",
  pickMachine: zh.value ? "先选择一台机器，再查看它的可安装渠道包。" : "Pick a machine first, then view its installable channel packages.",
  install: zh.value ? "安装" : "Install",
  installing: zh.value ? "安装中…" : "Installing…",
  installed: zh.value ? "已安装" : "Installed",
  notInCatalog: zh.value ? "目录中暂无此官方包" : "Not in the catalog yet",
  installedNote: zh.value ? "已安装在本机，可前往消息渠道查看状态。" : "Installed on this machine; see Message channels for status.",
  installFailed: zh.value ? "安装失败，请重试。" : "Install failed. Try again.",
  empty: zh.value ? "暂无可安装的官方消息渠道包。" : "No official message channel packages to install.",
}));

const CHANNEL_TYPES = Object.keys(OFFICIAL_CHANNEL_PACKAGES);
const CHANNEL_NAMES: Record<string, { zh: string; en: string }> = {
  discord: { zh: "Discord", en: "Discord" },
  feishu: { zh: "飞书", en: "Feishu" },
  weixin: { zh: "微信", en: "WeChat" },
  yuanbao: { zh: "元宝", en: "Yuanbao" },
  relay: { zh: "Relay 中继", en: "Relay" },
  web: { zh: "Web 工作台通道", en: "Web channel" },
};
function channelName(type: string): string {
  const names = CHANNEL_NAMES[type];
  return names ? (zh.value ? names.zh : names.en) : type;
}

const root = ref<HTMLElement | null>(null);
let disposed = false;
let epoch = 0;
const loading = ref(false);
const failed = ref(false);
const catalog = ref<MarketCatalogEntry[]>([]);
const busy = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, string>>({});
const justInstalled = ref<string | null>(null);

function routing(): RpcRouting | undefined {
  if (!props.relay) return undefined;
  const id = props.instanceId?.trim();
  return id ? { instanceId: id } : undefined;
}
const needsMachine = computed(() => props.relay === true && !props.instanceId?.trim());

interface DiscoverResult { plugins?: MarketCatalogEntry[]; catalog?: MarketCatalogEntry[] }
async function load(): Promise<void> {
  const current = ++epoch;
  const route = routing();
  if (props.relay && !route) {
    catalog.value = [];
    loading.value = false;
    failed.value = false;
    return;
  }
  const target = route?.instanceId ?? "";
  loading.value = true;
  failed.value = false;
  try {
    const result = await props.store.rpc<DiscoverResult | MarketCatalogEntry[]>("plugin.market.catalog", {}, route);
    if (!disposed && current === epoch && target === (routing()?.instanceId ?? "")) {
      catalog.value = Array.isArray(result) ? result : result.plugins ?? result.catalog ?? [];
      void consumePendingFocus();
    }
  } catch {
    if (!disposed && current === epoch) failed.value = true;
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}
/**
 * A jump intent from the channels segment. The rows only exist once this
 * machine's catalog has answered and rendered, so the intent is registered on
 * arrival (including segment mount) and consumed after the commit — bound to
 * the machine it was made for so a slow answer for a machine already left can
 * never take focus.
 */
let pendingFocus: { type: string; target: string } | null = null;
function currentTarget(): string {
  return routing()?.instanceId ?? "";
}
/** The reader has not moved focus onto a control of their own since the jump. */
function focusStillFree(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body || active === document.documentElement) return true;
  if (!active.isConnected) return true;
  return active === root.value;
}
function dropPendingFocusForOtherTarget(): void {
  if (pendingFocus && pendingFocus.target !== currentTarget()) pendingFocus = null;
}
async function consumePendingFocus(): Promise<void> {
  const pending = pendingFocus;
  if (!pending) return;
  if (disposed || pending.target !== currentTarget()) { pendingFocus = null; return; }
  if (!catalog.value.length) return;
  await nextTick();
  if (disposed || pendingFocus !== pending) return;
  if (pending.target !== currentTarget() || !focusStillFree()) { pendingFocus = null; return; }
  const scope = root.value;
  const install = scope?.querySelector<HTMLElement>(`[data-test="discover-install-${pending.type}"]`) ?? null;
  const row = scope?.querySelector<HTMLElement>(`[data-test="discover-row-${pending.type}"]`) ?? null;
  // A package the catalog does not carry (or a busy button) has no install
  // button to land on: the row itself takes focus instead of leaving BODY.
  const target = install && !(install as HTMLButtonElement).disabled ? install : row;
  pendingFocus = null;
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: "nearest" });
}
watch(() => [props.relay === true, props.instanceId?.trim() ?? ""] as const, () => {
  dropPendingFocusForOtherTarget();
  void load();
}, { immediate: true });
onBeforeUnmount(() => { disposed = true; epoch += 1; pendingFocus = null; });

function specFor(type: string): string | null { return officialChannelSpec(catalog.value, type); }
function installedFor(type: string): boolean { return officialChannelInstalled(catalog.value, type); }

async function install(type: string): Promise<void> {
  const spec = specFor(type);
  const route = routing();
  if (!spec || busy[type]) return;
  if (props.relay && !route) return;
  const target = route?.instanceId ?? "";
  const current = epoch;
  busy[type] = true;
  delete errors[type];
  justInstalled.value = null;
  try {
    await props.store.rpc("plugin.market.install", { kind: "npm", spec, enable: false }, route);
    if (disposed || current !== epoch || target !== (routing()?.instanceId ?? "")) return;
    justInstalled.value = type;
    emit("installed", type);
    await load();
  } catch {
    if (!disposed && current === epoch && target === (routing()?.instanceId ?? "")) {
      errors[type] = copy.value.installFailed;
    }
  } finally {
    if (!disposed) busy[type] = false;
  }
}

// The segment mounts on the jump (v-if), so the first focusType already set at
// mount must register too — there is no later prop change to rely on.
watch(() => props.focusType, (type) => {
  const value = type?.trim() ?? "";
  dropPendingFocusForOtherTarget();
  if (!value) { pendingFocus = null; return; }
  pendingFocus = { type: value, target: currentTarget() };
  void consumePendingFocus();
}, { immediate: true });
</script>

<template>
  <section ref="root" class="settings-card" data-test="discover-setting">
    <div class="settings-card-head">
      <div class="min-w-0">
        <h2>{{ copy.title }}</h2>
        <p>{{ copy.hint }}</p>
      </div>
      <UiButton variant="secondary" size="sm" data-test="discover-refresh" :disabled="loading || needsMachine" :busy="loading" @click="load">{{ copy.refresh }}</UiButton>
    </div>
    <p v-if="needsMachine" class="settings-note" data-test="discover-pick-machine" role="status">{{ copy.pickMachine }}</p>
    <p v-else-if="loading && !catalog.length" class="settings-note" data-test="discover-loading">{{ copy.loading }}</p>
    <div v-if="failed" class="settings-inline-error" role="alert" data-test="discover-error">
      <span>{{ copy.failed }}</span>
      <UiButton variant="secondary" size="sm" data-test="discover-retry" :disabled="loading" :busy="loading" @click="load">{{ copy.retry }}</UiButton>
    </div>
    <ul v-if="catalog.length" class="settings-list">
      <li v-for="type in CHANNEL_TYPES" :key="type" class="settings-row" tabindex="-1" :data-test="`discover-row-${type}`">
        <span class="min-w-0">
          <span class="block truncate text-sm text-fg" :title="OFFICIAL_CHANNEL_PACKAGES[type]">{{ channelName(type) }}</span>
          <span class="block truncate text-[11px] text-fg-muted" :title="OFFICIAL_CHANNEL_PACKAGES[type]">{{ OFFICIAL_CHANNEL_PACKAGES[type] }}</span>
          <span v-if="installedFor(type)" class="mt-0.5 block text-xs text-fg-muted" :data-test="`discover-installed-note-${type}`">
            {{ justInstalled === type ? copy.installed : copy.installedNote }}
          </span>
          <span v-else-if="!specFor(type)" class="mt-0.5 block text-xs text-fg-muted" :data-test="`discover-not-in-catalog-${type}`">{{ copy.notInCatalog }}</span>
          <span v-if="errors[type]" role="alert" class="mt-0.5 block text-xs text-danger-text" :data-test="`discover-error-${type}`">{{ errors[type] }}</span>
        </span>
        <span class="flex shrink-0 items-center gap-2">
          <span v-if="installedFor(type)" class="discover-pill" :data-test="`discover-installed-${type}`">{{ copy.installed }}</span>
          <UiButton
            v-else-if="specFor(type)"
            variant="secondary" size="sm"
            :data-test="`discover-install-${type}`"
            :disabled="busy[type]"
            :busy="busy[type]"
            :aria-label="`${copy.install} ${channelName(type)}`"
            @click="install(type)"
          >{{ busy[type] ? copy.installing : copy.install }}</UiButton>
        </span>
      </li>
    </ul>
    <p v-else-if="!failed && !loading && !needsMachine" class="settings-note" data-test="discover-empty" role="status">{{ copy.empty }}</p>
  </section>
</template>

<style scoped>
.discover-pill { display: inline-flex; align-items: center; min-height: 1.5rem; padding: 0.125rem 0.5rem; border-radius: 999px; font-size: 0.75rem; font-weight: 600; white-space: nowrap; background: rgb(var(--c-run) / 0.14); color: rgb(var(--c-fg)); }
</style>
