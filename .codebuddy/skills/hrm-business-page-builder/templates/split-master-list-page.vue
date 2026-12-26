<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import SplitListLayout from '@/components/common/business-list/SplitListLayout.vue';
import ChartCard from '@/components/common/ChartCard.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import QueryFilterPanel from '@/components/common/QueryFilterPanel.vue';
import { usePagination } from '@/composables/usePagination';

interface ScopeNode {
  id: string;
  name: string;
  children?: ScopeNode[];
}

interface MasterRow {
  id: string;
  name: string;
  scopeName: string;
  status: string;
}

const scopeOpen = ref(false);
const scopeTree = ref<ScopeNode[]>([]);
const selectedScope = ref<ScopeNode>();
const rows = ref<MasterRow[]>([]);
const loading = ref(false);
const drawerOpen = ref(false);
const filters = reactive({ keyword: '' });
const { page, pageSize, total, pageSizeOptions, reset } = usePagination({ defaultPageSize: 10 });
const selectedScopeLabel = computed(() => selectedScope.value?.name ?? '全部范围');

async function loadList() {
  // Pass selectedScope.value?.id through the page's existing API contract.
}

function selectScope(node: ScopeNode) {
  selectedScope.value = node;
  scopeOpen.value = false;
  reset();
  void loadList();
}

function search() {
  reset();
  void loadList();
}
</script>

<template>
  <BusinessListPage variant="split-master" :loading="loading">
    <template #workspace>
      <ChartCard class="list-page-header-card">
        <template #title>主数据列表</template>
        <template #extra><el-button type="primary">新增记录</el-button></template>
        <p class="page-subtitle">说明主数据来源和当前可维护范围。</p>
      </ChartCard>

      <ChartCard :padded="false" class="list-result-card">
        <SplitListLayout
          v-model:scope-open="scopeOpen"
          scope-title="选择范围"
          :selected-scope-label="selectedScopeLabel"
        >
          <template #scope>
            <el-tree
              :data="scopeTree"
              node-key="id"
              :props="{ label: 'name', children: 'children' }"
              highlight-current
              @node-click="selectScope"
            />
          </template>

          <QueryFilterPanel>
            <el-form :inline="true" @submit.prevent="search">
              <el-form-item label="关键字">
                <el-input v-model="filters.keyword" clearable placeholder="搜索主数据" />
              </el-form-item>
              <el-form-item><el-button type="primary" @click="search">查询</el-button></el-form-item>
            </el-form>
          </QueryFilterPanel>

          <div class="desktop-result-table">
            <el-table v-loading="loading" :data="rows" height="100%" class="app-table">
              <el-table-column prop="name" label="名称" min-width="160" />
              <el-table-column prop="scopeName" label="所属范围" min-width="140" />
              <el-table-column prop="status" label="状态" width="110" />
              <el-table-column label="操作" width="90" fixed="right">
                <template #default><el-button link type="primary" @click="drawerOpen = true">查看</el-button></template>
              </el-table-column>
            </el-table>
          </div>

          <div class="mobile-result-list mobile-result-list-stack">
            <MobileResultCard v-for="row in rows" :key="row.id">
              <template #title>{{ row.name }}</template>
              <template #status><el-tag size="small">{{ row.status }}</el-tag></template>
              <div class="mobile-result-field">
                <span class="mobile-result-field__label">所属范围</span>
                <span class="mobile-result-field__value">{{ row.scopeName }}</span>
              </div>
              <template #actions><el-button link type="primary" @click="drawerOpen = true">查看</el-button></template>
            </MobileResultCard>
          </div>

          <ListPagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            :page-sizes="pageSizeOptions"
            :total="total"
            @change="loadList"
          />
        </SplitListLayout>
      </ChartCard>

      <BusinessDetailDrawer v-model="drawerOpen" title="主数据详情" variant="standard">
        <section aria-label="主数据详情">在这里放置现有详情或维护表单。</section>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.page-subtitle { margin: 0; color: var(--el-text-color-secondary); font-size: 13px; }
.mobile-result-list-stack { display: grid; gap: 10px; }
</style>
