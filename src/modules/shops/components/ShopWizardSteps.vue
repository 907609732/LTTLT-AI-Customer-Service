<script setup lang="ts">
defineProps<{
  steps: readonly string[]
  current: number
  passedThrough?: number
  label: string
  deferred?: number
  disabled?: (index: number) => boolean
  stepTitle?: (index: number, label: string) => string
}>()
const emit = defineEmits<{ select: [index: number] }>()
</script>

<template>
  <nav class="wizard-steps" :aria-label="label">
    <component
      :is="disabled ? 'button' : 'span'"
      v-for="(step, index) in steps"
      :key="step"
      class="wizard-step"
      :class="{
        active: current === index,
        passed: index < Math.min(current, passedThrough ?? current) && deferred !== index,
      }"
      :type="disabled ? 'button' : undefined"
      :disabled="disabled?.(index)"
      :title="deferred === index ? '稍后继续' : stepTitle?.(index, step)"
      :aria-current="current === index ? 'step' : undefined"
      @click="disabled && emit('select', index)"
    >
      <span class="step-circle">{{
        deferred === index
          ? '—'
          : index < Math.min(current, passedThrough ?? current)
            ? '✓'
            : index + 1
      }}</span>
      <span>{{ step }}</span>
    </component>
  </nav>
</template>

<style scoped>
.wizard-steps {
  display: flex;
}
.wizard-step {
  border: 0;
  padding: 0;
  background: transparent;
  font-family: inherit;

  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  text-align: center;
  color: #a0a8b5;
  font-size: 14px;
}
button.wizard-step:enabled {
  cursor: pointer;
}
button.wizard-step:enabled:not(.active, .passed) {
  color: #536780;
}
button.wizard-step:enabled:hover {
  color: #2468ff;
}
.wizard-step:focus-visible {
  outline: 2px solid #2468ff;
  outline-offset: 5px;
  border-radius: 4px;
}
.wizard-step:disabled {
  cursor: default;
}
.wizard-step:not(:last-child)::after {
  content: '';
  position: absolute;
  height: 1px;
  left: calc(50% + 11px);
  right: calc(-50% + 11px);
  top: 10px;
  background: #aab2be;
  pointer-events: none;
}
.wizard-step.passed::after {
  background: #63c83d;
}
.step-circle {
  border: 1px solid currentColor;
  border-radius: 50%;
  background: #fff;
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  font-size: 12px;
}
.wizard-step.active {
  color: #172231;
  font-weight: 600;
}
.wizard-step.passed {
  color: #62c43a;
}
.wizard-step.active .step-circle {
  color: white;
  border-color: #3665ef;
  background: #3665ef;
}
@container shop-guide (min-width: 1200px) {
  .wizard-step {
    font-size: 16px;
  }
}
@container shop-guide (max-width: 700px) {
  .wizard-step {
    font-size: 11px;
    gap: 7px;
  }
}
</style>
