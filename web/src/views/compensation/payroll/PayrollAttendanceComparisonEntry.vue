<script setup lang="ts">
import { useRoute } from 'vue-router';
import PayrollAttendanceView from './PayrollAttendanceView.vue';
import PayrollAttendanceComparison from './PayrollAttendanceComparison.vue';

const route = useRoute();
</script>

<template>
  <PayrollAttendanceView v-if="route.query.view === 'summary' && route.query.subjectId && route.query.subjectIds === undefined" />
  <PayrollAttendanceComparison v-else />
</template>
