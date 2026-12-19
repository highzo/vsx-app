<template>
  <view class="wrap">
    <!-- 总说明 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">00</text><text class="h2">这个 App 怎么用</text></view>
      </view>
      <view class="hint">
        剪辑和配音都在电脑上跑，手机只负责选片、下指令、看成片。手机不用装 ffmpeg。
      </view>
      <view class="hint">
        第一次用先在电脑上双击 run-lan.bat，否则下面所有按钮都会报连不上
      </view>
    </view>

    <!-- 01 连电脑 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">01</text><text class="h2">先连上电脑</text></view>
      </view>
      <view class="kv">
        <text class="k">启动</text><text class="v">电脑上双击 run-lan.bat</text>
      </view>
      <view class="kv">
        <text class="k">地址</text><text class="v">手机填 http://电脑IP:8787</text>
      </view>
      <view class="kv">
        <text class="k">口令</text><text class="v">6 位，在电脑的 data\app_token.txt 里</text>
      </view>
      <view class="hint">
        口令重启不变，填一次就行。手机和电脑要在同一个 Wi-Fi 下。
      </view>
    </view>

    <!-- 02 配音 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">02</text><text class="h2">配音只有系统语音</text></view>
      </view>
      <view class="kv">
        <text class="k">现状</text><text class="v">微软在线音色 2025 年起拒绝访问（403）</text>
      </view>
      <view class="kv">
        <text class="k">在用</text><text class="v">Windows 的「慧慧」</text>
      </view>
      <view class="kv">
        <text class="k">三档</text><text class="v">原声 / 低沉 / 清亮，靠变调做的</text>
      </view>
      <view class="hint">
        三档本质还是同一个人的嗓音，只是音高不同，听感上会有区别。
      </view>
    </view>

    <!-- 03 出片慢 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">03</text><text class="h2">出片慢是正常的</text></view>
      </view>
      <view class="kv">
        <text class="k">耗时</text><text class="v">几十秒到几分钟</text>
      </view>
      <view class="kv">
        <text class="k">原因</text><text class="v">合成走 ffmpeg，在电脑上跑</text>
      </view>
      <view class="hint">
        进度条会动，说明在跑，别重复点。重复点会排队，反而更慢。
      </view>
    </view>

    <!-- 04 装到手机 -->
    <view class="card">
      <view class="card-head">
        <view><text class="idx">04</text><text class="h2">怎么装到手机上</text></view>
      </view>
      <view class="kv">
        <text class="k">第一步</text><text class="v">HBuilderX 导入这个工程</text>
      </view>
      <view class="kv">
        <text class="k">第二步</text><text class="v">manifest.json 换掉占位 appid</text>
      </view>
      <view class="kv">
        <text class="k">第三步</text><text class="v">云打包，出 apk 装到手机</text>
      </view>
      <view class="hint">
        appid 不换的话云打包会报错，去 DCloud 开发者中心申请一个自己的。
      </view>
    </view>
  </view>
</template>

<script setup>
/* 帮助页是纯静态说明，不需要请求接口，也不需要 store */
</script>
