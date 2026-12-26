<script setup lang="ts">
import { reactive, ref } from 'vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import QueryFilterPanel from '@/components/common/QueryFilterPanel.vue';
import { usePagination } from '@/composables/usePagination';

interface RecordRow {
  id: string;
  name: string;
  status: string;
}

const rows = ref<RecordRow[]>([]);
const loading = ref(false);
const saving = ref(false);
const loadError = ref('');
const drawerOpen = ref(false);
const selected = ref<RecordRow>();
const filters = reactive({ keyword: '', status: '' });
const { page, pageSize, total, pageSizeOptions, reset } = usePagination({ defaultPageSize: 10 });

async function loadList() {
  // Call the page's existing list API with filters, page, and pageSize here.
}

function search() {
  reset();
  void loadList();
}

function resetFilters() {
  Object.assign(filters, { keyword: '', status: '' });
  search();
}

function openDetail(row?: RecordRow) {
  selected.value = row;
  drawerOpen.value = true;
}

async function save() {
  // Submit through the page's existing API. Keep the drawer open on failure.
  // On success: close the drawer and await loadList().
}
</script>

<template>
  <BusinessListPage variant="record" :loading="loading">
    <template #title>业务台账</template>
    <template #subtitle>用一句业务说明交代范围或口径；没有价值时删除此插槽。</template>
    <template #primary-action>
      <el-button type="primary" @click="openDetail()">新增记录</el-button>
    </template>

    <template #filters>
      <QueryFilterPanel>
        <el-form :inline="true" @submit.prevent="search">
          <el-form-item label="关键字">
            <el-input v-model="filters.keyword" clearable placeholder="搜索业务对象" />
          </el-form-item>
          <el-form-item label="状态">
            <el-select v-model="filters.status" clearable placeholder="全部状态" />
          </el-form-item>
          <el-form-item>
            <el-button type="primary" @click="search">查询</el-button>
            <el-button @click="resetFilters">重置</el-button>
          </el-form-item>
        </el-form>
      </QueryFilterPanel>
    </template>

    <template #feedback>
      <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" />
    </template>

    <template #desktop-list>
      <el-table v-loading="loading" :data="rows" height="100%" class="app-table" empty-text="暂无记录">
        <el-table-column prop="name" label="名称" min-width="160" />
        <el-table-column prop="status" label="状态" width="120" />
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openDetail(row as RecordRow)">查看</el-button>
          </template>
        </el-table-column>
      </el-table>
    </template>

    <template #mobile-list>
      <div v-loading="loading" class="mobile-result-list-stack">
        <el-empty v-if="!loading && !rows.length && !loadError" description="暂无记录" />
        <MobileResultCard v-for="row in rows" :key="row.id">
          <template #title>{{ row.name }}</template>
          <template #status><el-tag size="small">{{ row.status }}</el-tag></template>
          <template #actions>
            <el-button link type="primary" @click="openDetail(row)">查看</el-button>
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
        v-model="drawerOpen"
        :title="selected ? '查看记录' : '新增记录'"
        variant="standard"
        :saving="saving"
      >
        <section aria-label="业务详情">在这里放置现有详情或编辑表单。</section>
        <template #footer>
          <el-button :disabled="saving" @click="drawerOpen = false">取消</el-button>
          <el-button type="primary" :loading="saving" @click="save">保存</el-button>
        </template>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.mobile-result-list-stack { display: grid; gap: 10px; }
</style>
