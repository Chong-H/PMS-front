import './assets/main.css'

import { createApp } from 'vue'
import { createPinia } from 'pinia'

import App from './App.vue'
import { installAndroidBackHandler } from './androidBack'
import router from './router'

createApp(App)
  .use(createPinia())
  .use(router)
  .mount('#app')

installAndroidBackHandler(router)
