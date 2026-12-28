<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronDown, RotateCcw, Shuffle, Sparkles } from "lucide-vue-next";
import {
  BOT_AVATAR_SHAPES,
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EXPRESSIONS,
  sameBotAvatar,
  type BotAvatarConfig,
  type CharacterAvatarConfig,
  type ExpressionId,
} from "../lib/bot-avatar/types";
import type { BotAvatarState } from "../lib/bot-avatar-state";
import { AVATAR_PALETTE, randomCharacterAvatar } from "../lib/bot-avatar/catalog";
import BotAvatar from "./BotAvatar.vue";

const props = withDefaults(defineProps<{
  modelValue?: BotAvatarConfig;
  driver?: string | null;
  name?: string;
  previewState?: BotAvatarState;
}>(), { previewState: "idle" });
const emit = defineEmits<{
  "update:modelValue": [value: BotAvatarConfig | undefined];
  "update:previewState": [value: BotAvatarState];
}>();
const { t, locale } = useI18n();
const localized = (english: string, chinese: string) => locale.value.toLowerCase().startsWith("zh") ? chinese : english;
const previewState = computed(() => props.previewState);
const previewRevision = ref(0);
function preview(state: BotAvatarState): void {
  emit("update:previewState", state);
  previewRevision.value++;
}
const expandedExpressions = ref(false);
const previewStates = ["idle", "working", "streaming", "waiting", "completed"] as const;
const commonExpressions: ExpressionId[] = ["neutre", "curieux", "attentif", "heureux", "fier", "somnolent"];
const expressions = computed(() => expandedExpressions.value
  ? [...commonExpressions, ...BOT_AVATAR_EXPRESSIONS.filter((id) => !commonExpressions.includes(id))]
  : commonExpressions);

function character(overrides: Partial<CharacterAvatarConfig> = {}): CharacterAvatarConfig {
  return { version: 1, kind: "character", shape: "cercle", color: "bleu", expression: "neutre", motion: "auto", ...overrides };
}
const selectedCharacter = computed(() => props.modelValue?.kind === "character" ? props.modelValue : character());
const presets = [
  { id: "classic", avatar: character() },
  { id: "curious", avatar: character({ shape: "galet", color: "turquoise", expression: "curieux" }) },
  { id: "focused", avatar: character({ shape: "squircle", color: "violet", expression: "attentif" }) },
  { id: "sunny", avatar: character({ shape: "nuage", color: "ambre", expression: "heureux" }) },
  { id: "bold", avatar: character({ shape: "hexagone", color: "rouge", expression: "fier" }) },
  { id: "gentle", avatar: character({ shape: "goutte", color: "creme", expression: "timide" }) },
];
const choiceClass = (selected: boolean) => selected
  ? "border border-accent bg-accent-soft text-accent-text"
  : "border border-hairline bg-bg/40 text-fg-muted hover:bg-fill-hover hover:text-fg";
// A swatch is the colour itself, so the card behind it stays quiet: the selection reads
// from the offset ring and the check, not from a second tinted panel.
const swatchClass = (selected: boolean) => selected
  ? "border border-hairline-strong bg-bg/60 text-fg"
  : "border border-transparent text-fg-muted hover:bg-fill-hover hover:text-fg";
const hasCharacter = computed(() => props.modelValue?.kind === "character");
function updateCharacter(change: Partial<CharacterAvatarConfig>): void {
  emit("update:modelValue", { ...selectedCharacter.value, ...change });
}
const combinationKey = (avatar: CharacterAvatarConfig) => `${avatar.shape}|${avatar.color}|${avatar.expression}`;
function randomize(): void {
  const current = selectedCharacter.value;
  const currentKey = combinationKey(current);
  let next = randomCharacterAvatar();
  for (let attempt = 0; attempt < 12 && combinationKey(next) === currentKey; attempt += 1) next = randomCharacterAvatar();
  // Math.random can keep returning the same bucket; guarantee a new character anyway.
  if (combinationKey(next) === currentKey) {
    const index = BOT_AVATAR_SHAPES.indexOf(next.shape);
    next = { ...next, shape: BOT_AVATAR_SHAPES[(index + 1) % BOT_AVATAR_SHAPES.length]! };
  }
  emit("update:modelValue", { ...next, motion: current.motion });
}
</script>

<template>
  <div class="grid min-w-0 grid-cols-1 gap-5 md:grid-cols-[220px_minmax(0,1fr)]">
    <section :aria-label="t('bot.avatar.preview.title')" class="min-w-0 self-start rounded-xl border border-hairline bg-bg/40 p-4 md:sticky md:top-0">
      <div class="flex items-center gap-1.5 text-xs font-medium text-fg-muted">
        <Sparkles :size="14" /> {{ t('bot.avatar.preview.title') }}
      </div>
      <div class="flex flex-col items-center gap-3 py-5">
        <div class="grid h-36 w-36 place-items-center rounded-xl border border-hairline bg-bg/40">
          <BotAvatar :avatar="modelValue" :driver="driver" :name="name" :size="120" :state="previewState"
                     :activity-key="`avatar-editor-preview:${previewRevision}`" follow preview />
        </div>
        <div class="max-w-full text-center">
          <p class="break-words text-sm font-semibold text-fg">{{ name || t('bot.avatar.preview.unnamed') }}</p>
          <p class="mt-1 text-xs text-fg-muted" aria-live="polite">{{ t(`bot.avatar.states.${previewState}`) }}</p>
        </div>
      </div>
      <div class="flex flex-wrap justify-center gap-1.5" role="group" :aria-label="t('bot.avatar.preview.states')">
        <button v-for="state in previewStates" :key="state" type="button" :data-test="`avatar-preview-${state}`"
                :aria-pressed="previewState === state" class="min-h-11 rounded-sm px-2 py-1 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-0"
                :class="choiceClass(previewState === state)" @click="preview(state)">
          {{ t(`bot.avatar.states.${state}`) }}
        </button>
      </div>
      <p class="mt-2 text-center text-xs leading-relaxed text-fg-muted">{{ t('bot.avatar.preview.hint') }}</p>
      <div class="mt-4 pt-3">
        <p class="text-xs font-medium text-fg-muted">{{ t('bot.avatar.preview.sizes') }}</p>
        <div class="mt-3 flex items-end justify-center gap-5">
          <div v-for="size in [20, 28, 36]" :key="size" class="flex flex-col items-center gap-2">
            <BotAvatar :avatar="modelValue" :driver="driver" :name="name" :size="size" static />
            <span class="text-xs tabular-nums text-fg-muted">{{ t('bot.avatar.preview.px', { size }) }}</span>
          </div>
        </div>
      </div>
    </section>

    <div class="min-w-0 space-y-5">
      <section v-if="modelValue?.kind === 'text'" class="rounded-2xl bg-raised p-3" :aria-label="t('bot.avatar.text.title')">
        <h3 class="text-xs font-semibold">{{ t('bot.avatar.text.title') }}</h3>
        <p class="mt-1 text-xs leading-relaxed text-fg-muted">{{ t('bot.avatar.text.notice') }}</p>
        <p data-test="avatar-retained-text" class="mt-3 whitespace-pre-wrap break-all rounded-lg ui-well p-2 text-xs text-fg">{{ modelValue.value }}</p>
        <button type="button" data-test="avatar-replace-text" class="mt-3 rounded-lg px-3 py-1.5 text-xs font-medium text-accent-text hover:bg-accent-soft"
                @click="emit('update:modelValue', character())">{{ t('bot.avatar.text.replace') }}</button>
      </section>
      <p v-else-if="!modelValue" class="rounded-2xl bg-raised p-3 text-xs leading-relaxed text-fg-muted">{{ t('bot.avatar.defaultNotice') }}</p>

      <section :aria-label="t('bot.avatar.presets.title')">
        <div class="mb-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-semibold">{{ t('bot.avatar.presets.title') }}</h3>
          <button type="button" data-test="avatar-randomize"
                  class="flex min-h-11 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-accent-text transition-colors hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-0 sm:px-2 sm:py-1"
                  @click="randomize">
            <Shuffle :size="14" aria-hidden="true" /> {{ localized("Randomize", "随机搭配") }}
          </button>
        </div>
        <div class="grid grid-cols-3 gap-2">
          <button v-for="preset in presets" :key="preset.id" type="button" :data-test="`avatar-preset-${preset.id}`"
                  :aria-pressed="sameBotAvatar(modelValue, preset.avatar)" class="flex min-h-11 min-w-0 flex-col items-center gap-1.5 rounded-2xl p-2 transition-colors focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none"
                  :class="choiceClass(sameBotAvatar(modelValue, preset.avatar))" @click="emit('update:modelValue', { ...preset.avatar })">
            <BotAvatar :avatar="preset.avatar" :size="36" static />
            <span class="w-full break-words text-center text-xs">{{ t(`bot.avatar.presets.${preset.id}`) }}</span>
          </button>
        </div>
      </section>

      <section :aria-label="t('bot.avatar.shape')">
        <h3 class="mb-2 text-xs font-semibold">{{ t('bot.avatar.shape') }}</h3>
        <div class="grid grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-2">
          <button v-for="shape in BOT_AVATAR_SHAPES" :key="shape" type="button" :data-test="`avatar-shape-${shape}`"
                  :aria-pressed="hasCharacter && selectedCharacter.shape === shape" class="flex min-h-11 min-w-0 flex-col items-center gap-1.5 rounded-lg p-2 transition-colors focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-0"
                  :class="choiceClass(hasCharacter && selectedCharacter.shape === shape)" @click="updateCharacter({ shape })">
            <BotAvatar :avatar="{ ...selectedCharacter, shape }" :size="30" static />
            <span class="w-full break-words text-center text-xs">{{ t(`bot.avatar.shapes.${shape}`) }}</span>
          </button>
        </div>
      </section>

      <section :aria-label="t('bot.avatar.color')">
        <h3 class="mb-2 text-xs font-semibold">{{ t('bot.avatar.color') }}</h3>
        <div class="grid grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-2">
          <button v-for="color in BOT_AVATAR_COLORS" :key="color" type="button" :data-test="`avatar-color-${color}`"
                  :aria-pressed="hasCharacter && selectedCharacter.color === color" class="flex min-h-11 min-w-0 flex-col items-center gap-1.5 rounded-lg px-1 py-2 transition-colors focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-0"
                  :class="swatchClass(hasCharacter && selectedCharacter.color === color)" @click="updateCharacter({ color })">
            <span class="grid h-6 w-6 place-items-center rounded-full transition-transform duration-150 motion-reduce:transition-none"
                  :class="hasCharacter && selectedCharacter.color === color ? 'scale-110 ring-2 ring-accent ring-offset-2 ring-offset-surface' : 'ring-1 ring-black/20'"
                  :style="{ backgroundColor: AVATAR_PALETTE[color] }">
              <Check v-if="hasCharacter && selectedCharacter.color === color" :size="14" :stroke-width="3" aria-hidden="true"
                     :class="color === 'creme' ? 'avatar-check avatar-check-on-creme' : 'avatar-check'" />
            </span>
            <span class="w-full break-words text-center text-xs">{{ t(`bot.avatar.colors.${color}`) }}</span>
          </button>
        </div>
      </section>

      <section :aria-label="t('bot.avatar.expression')">
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-semibold">{{ t('bot.avatar.expression') }}</h3>
          <button type="button" data-test="avatar-expressions-toggle" :aria-expanded="expandedExpressions" aria-controls="avatar-expression-options"
                  class="flex items-center gap-1 text-xs text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-accent" @click="expandedExpressions = !expandedExpressions">
            {{ t(expandedExpressions ? 'bot.avatar.commonExpressions' : 'bot.avatar.allExpressions') }}
            <ChevronDown :size="12" :class="{ 'rotate-180': expandedExpressions }" />
          </button>
        </div>
        <div id="avatar-expression-options" class="grid grid-cols-[repeat(auto-fit,minmax(4.5rem,1fr))] gap-2">
          <button v-for="expression in expressions" :key="expression" type="button" :data-test="`avatar-expression-${expression}`"
                  :aria-pressed="hasCharacter && selectedCharacter.expression === expression" class="flex min-h-11 min-w-0 flex-col items-center gap-1 rounded-lg p-2 transition-colors focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-0"
                  :class="choiceClass(hasCharacter && selectedCharacter.expression === expression)" @click="updateCharacter({ expression })">
            <BotAvatar :avatar="{ ...selectedCharacter, expression }" :size="28" static />
            <span class="w-full break-words text-center text-xs">{{ t(`bot.avatar.expressions.${expression}`) }}</span>
          </button>
        </div>
        <p v-if="hasCharacter && !expressions.includes(selectedCharacter.expression)" class="mt-2 text-xs text-fg-muted">
          {{ t('bot.avatar.selectedExpression', { expression: t(`bot.avatar.expressions.${selectedCharacter.expression}`) }) }}
        </p>
      </section>

      <div class="rounded-2xl p-3">
        <label class="flex cursor-pointer items-center gap-2 text-xs font-medium">
          <input type="checkbox" data-test="avatar-motion" :checked="hasCharacter && selectedCharacter.motion === 'auto'"
                 class="rounded-sm border-hairline text-accent focus:ring-accent" @change="updateCharacter({ motion: ($event.target as HTMLInputElement).checked ? 'auto' : 'off' })" />
          {{ t('bot.avatar.motion.title') }}
        </label>
        <p class="mt-1.5 text-xs leading-relaxed text-fg-muted">{{ t('bot.avatar.motion.hint') }}</p>
      </div>
      <button type="button" data-test="avatar-reset" :disabled="!modelValue"
              class="flex min-h-11 items-center gap-1.5 rounded-lg px-1 py-1 text-xs text-fg-muted transition-colors hover:text-fg disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent motion-reduce:transition-none sm:min-h-0"
              @click="emit('update:modelValue', undefined)">
        <RotateCcw :size="13" /> {{ t('bot.avatar.restoreDefault') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.avatar-check { color: rgb(var(--c-on-accent)); }
.avatar-check-on-creme { color: rgb(var(--c-fg)); }
</style>
