<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import QueryFilterPanel from '@/components/common/QueryFilterPanel.vue';
import { usePagination } from '@/composables/usePagination';

interface WorkflowRow {
  id: string;
  subject: string;
  status: string;
  currentOwner: string;
}

const LIST_ROUTE_NAME = 'BusinessWorkflowList';
const DETAIL_ROUTE_NAME = 'BusinessWorkflowDetail';
const route = useRoute();
const router = useRouter();
const rows = ref<WorkflowRow[]>([]);
const loading = ref(false);
const filters = reactive({ keyword: '', status: '' });
const { page, pageSize, total, pageSizeOptions, reset } = usePagination({ defaultPageSize: 10 });
const detailOpen = computed(() => route.name === DETAIL_ROUTE_NAME);
const openedFromList = ref(false);

async function loadList() {
  // Call the existing workflow list API with the current data scope and filters.
}

function search() {
  reset();
  void loadList();
}

function openDetail(id: string) {
  openedFromList.value = true;
  void router.push({ name: DETAIL_ROUTE_NAME, params: { id }, query: route.query });
}

function closeDetail() {
  if (openedFromList.value) {
    openedFromList.value = false;
    router.back();
    return;
  }
  void router.replace({ name: LIST_ROUTE_NAME, query: route.query });
}

function handleDetailVisibility(value: boolean) {
  if (!value && detailOpen.value) closeDetail();
}
</script>

<template>
  <BusinessListPage variant="workflow" :loading="loading">
    <template #title>流程任务</template>

    <template #filters>
      <QueryFilterPanel>
        <el-form :inline="true" @submit.prevent="search">
          <el-form-item label="状态">
            <el-select v-model="filters.status" clearable placeholder="全部状态" />
          </el-form-item>
          <el-form-item label="关键字">
            <el-input v-model="filters.keyword" clearable placeholder="搜索业务对象" />
          </el-form-item>
          <el-form-item><el-button type="primary" @click="search">查询</el-button></el-form-item>
        </el-form>
      </QueryFilterPanel>
    </template>

    <template #desktop-list>
      <el-table v-loading="loading" :data="rows" height="100%" class="app-table">
        <el-table-column prop="subject" label="业务对象" min-width="160" />
        <el-table-column prop="status" label="当前状态" width="120" />
        <el-table-column prop="currentOwner" label="当前责任" min-width="140" />
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail((row as WorkflowRow).id)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <template #mobile-list>
      <div v-loading="loading" class="mobile-result-list-stack">
        <MobileResultCard v-for="row in rows" :key="row.id">
          <template #title>{{ row.subject }}</template>
          <template #status><el-tag size="small">{{ row.status }}</el-tag></template>
          <div class="mobile-result-field">
            <span class="mobile-result-field__label">当前责任</span>
            <span class="mobile-result-field__value">{{ row.currentOwner }}</span>
          </div>
          <template #actions>
            <el-button link type="primary" @click="openDetail(row.id)">查看</el-button>
          </template>
        </MobileResultCard>
      </div>
    </template>

    <template #pagination>
      <ListPagination
        v-model:current-page="page"
        v-model:page-size="pageSize"
        :page-sizes="pageSizeOptions"
        :total="total"
        @change="loadList"
      />
    </template>

    <template #detail>
      <BusinessDetailDrawer
        :model-value="detailOpen"
        title="流程详情"
        variant="workflow"
        @update:model-value="handleDetailVisibility"
      >
        <RouterView v-slot="{ Component }">
          <component :is="Component" @changed="loadList" />
        </RouterView>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.mobile-result-list-stack { display: grid; gap: 10px; }
</style>
