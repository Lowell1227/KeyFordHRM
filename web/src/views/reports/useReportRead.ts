import { onScopeDispose, reactive, type Ref } from 'vue';

// Each report region owns its request lifetime. A previous scope may finish
// after a switch, a retry or a clear, including with a late error.
export function useReportRead<T>(label: string, value: Ref<T>, empty: T) {
  const state = reactive({ loading: false, error: '', denied: false });
  let generation = 0;

  function clear() {
    generation++;
    value.value = empty;
    state.error = '';
    state.denied = false;
    state.loading = false;
  }

  async function load(read: () => Promise<T>) {
    clear();
    const request = generation;
    state.loading = true;
    try {
      const next = await read();
      if (request !== generation) return false;
      value.value = next;
      return true;
    } catch (error) {
      if (request !== generation) return false;
      const status = (error as { response?: { status?: number } }).response?.status;
      state.denied = status === 401 || status === 403;
      state.error = state.denied ? '无权查看' + label : label + '读取失败';
      return false;
    } finally {
      if (request === generation) state.loading = false;
    }
  }

  onScopeDispose(() => { generation++; });
  return Object.assign(state, { clear, load });
}
