# Infinite Canvas Documentation Index

## Overview

- [Quick Start](/docs/overview/quick-start)
- [Features](/docs/overview/features)
- [Deploy on Render](/docs/overview/render)
- [Docker Deployment](/docs/overview/docker)
- [Third-party Prompt Sources](/docs/overview/third-party-prompt-repositories)

## Canvas Guide

- [Canvas Node Guide](/docs/canvas/canvas-node-manual)
- [Canvas Shortcuts](/docs/canvas/canvas-shortcuts)

## Development and Data

- [Local Development](/docs/development/local-development)
- [ONE 对接指南](/docs/development/one-integration)
- [ONE 应用 Pi 接入规范](/docs/development/one-pi-integration)
- [用户页面流量巡检](/docs/development/page-size-audit)
- [Multi-user Cloud Backend](/docs/development/cloud-backend)
- [Local TokenONE Integration](/docs/development/local-tokenone)
- [Canvas Data Structure](/docs/development/canvas-data-structure)
- [How the Local Codex Connection Works](/docs/development/local-codex-canvas)

## Business

- [Open-source License](/docs/business/license)
- [Business Cooperation](/docs/business/business)

## Support and Security

- [Report a Vulnerability](/docs/support/security)
- [Sponsor the Project](/docs/support/sponsor)

## Project Progress

- [无限画布开放方案](/docs/progress/infinite-canvas-plan)
- [轻量服务端 Agent 方案](/docs/progress/server-agent-plan)
- [Pi Agent 替换评估](/docs/progress/pi-agent-evaluation)
- [WAN3 统一协议接入方案](/docs/progress/wan3-integration-plan)
- [音频工作台与画布接入方案](/docs/progress/audio-integration-plan)
- [Reseller 登录会话恢复交接说明](handoffs/reseller-session-recovery.md)
- [CreativeONE 标准统一登录交接](handoffs/creativeone-one-auth.md)
- [CreativeONE 远程与本地 MCP、浏览器授权和个人访问令牌](../mcp/README.md)
- [BotONE 对接公共创作接口](handoffs/bot-creative-service-integration.md)
- [Reseller 应用模型价格接口方案](handoffs/reseller-app-pricing.md)
- [Changelog](/docs/progress/changelog)
- [Pending Tests](/docs/progress/pending-test)
- [TODO](/docs/progress/todo)

## Notes

- 项目仅支持登录后的服务端模式，业务数据按账号保存在 PostgreSQL 与媒体卷；浏览器仅缓存展示状态和设备偏好，TokenONE Key 不下发浏览器。
- 尚待真实联调及生产部署验收的事项见 Pending Tests 和 TODO。
