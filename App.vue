<script>
import { boot } from './common/store.js'

export default {
  onLaunch() {
    // 启动就把引擎连上，页面进来不用再等一次
    boot().catch(() => {})
  },
}
</script>

<style>
/* 全局样式在 styles/app.css，这里只放 App 级的东西 */
</style>
