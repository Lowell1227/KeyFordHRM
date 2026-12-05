import { createApp, defineComponent, h } from 'vue';
import { createPinia } from 'pinia';
import { createRouter, createWebHistory, RouterView, useRoute } from 'vue-router';
import ElementPlus, { ElButton } from 'element-plus';
import 'element-plus/dist/index.css';
import '@/styles/theme.css';
import { useAuthStore } from '@/stores/auth.store';
import EmployeePeriodReviewWorkspace from '../EmployeePeriodReviewWorkspace.vue';
import ManagerPeriodReviewWorkspace from '../ManagerPeriodReviewWorkspace.vue';
import PeriodReviewEntryView from '../../PeriodReviewEntryView.vue';
import TaskDetailView from '../../TaskDetailView.vue';
import TaskListView from '../../TaskListView.vue';

const params = new URLSearchParams(location.search);
const manager = params.get('role') === 'manager';
const mode = params.get('mode') || 'detail';
const pinia = createPinia();
const auth = useAuthStore(pinia);
auth.token = 'fictional-handoff-component';
auth.user = { id: manager ? 'fictional-manager' : 'fictional-employee', name: '虚构参与人', sysRole: 'employee',
  businessCapabilities: { canManageTeam: manager } } as typeof auth.user;

const ListHost = defineComponent({ setup() {
  const route = useRoute();
  return () => route.query.taskId ? h(manager ? ManagerPeriodReviewWorkspace : EmployeePeriodReviewWorkspace, {
    taskId: String(route.query.taskId), periodId: String(route.query.periodId),
  }) : h('p', { 'data-testid': 'handoff-queue' }, '评分队列');
} });
const router = createRouter({ history: createWebHistory(location.pathname), routes: [
  { path: '/tasks', name: 'MyTasks', component: mode === 'real-list' ? TaskListView : ListHost },
  { path: '/tasks/:id', name: 'TaskDetail', component: TaskDetailView },
  { path: '/tasks/:id/periods/:periodId', name: 'PeriodReviewEntry', component: PeriodReviewEntryView },
  { path: '/other', component: { render: () => h('p', '其他页面') } },
] });
const queue = { path: '/tasks', query: { scope: manager ? 'team' : 'mine', stage: 'manager-eval', cycleId: 'fictional-cycle' } };
await router.push(queue);
if (mode === 'entry') await router.push('/tasks/fictional-task/periods/fictional-october');
else if (mode === 'list' || mode === 'real-list') await router.push({ path: '/tasks', query: { ...queue.query, taskId: 'fictional-task', periodId: 'fictional-october' } });
else await router.push('/tasks/fictional-task?stage=self-eval&periodId=fictional-october');

function changeContext(otherEmployee: boolean) {
  const current = router.currentRoute.value;
  const id = otherEmployee ? 'fictional-other-task' : 'fictional-task';
  const periodId = otherEmployee ? 'fictional-other-period' : 'fictional-november';
  if (mode === 'entry') return router.push(`/tasks/${id}/periods/${periodId}`);
  return router.push({ path: mode === 'list' || mode === 'real-list' ? '/tasks' : `/tasks/${id}`, query: {
    ...current.query, periodId, ...(mode === 'list' || mode === 'real-list' ? { taskId: id } : {}),
  } });
}

createApp({ render: () => h('main', { style: 'padding: 12px; min-width: 0' }, [
  h('nav', { style: 'display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px' }, [
    h(ElButton, { onClick: () => changeContext(false) }, () => '换月份'),
    h(ElButton, { onClick: () => changeContext(true) }, () => '换员工'),
    h(ElButton, { onClick: () => router.push(queue) }, () => '回列表'),
    h(ElButton, { onClick: () => router.push('/other') }, () => '离开任务页'),
  ]),
  h('output', { 'data-testid': 'handoff-route', style: 'display: block; overflow-wrap: anywhere' }, router.currentRoute.value.fullPath),
  h(RouterView),
]) }).use(pinia).use(router).use(ElementPlus).mount('#app');
