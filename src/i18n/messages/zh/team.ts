import type { Messages } from "../../types";

export const team = {
  templates: {
    developer: {
      name: "研发",
      title: "研发",
      description: "负责在项目中实现功能、修复问题并完成自检。",
      responsibility: "负责实现与修改代码，说明关键改动、验证结果与未覆盖边界。",
    },
    reviewer: {
      name: "评审",
      title: "评审",
      description: "严格只读的代码与方案评审，不修改任何文件。",
      responsibility: "只读审查改动、风险、测试覆盖与需求符合度，给出明确结论和问题清单，绝不修改代码或文件。",
    },
    tester: {
      name: "测试",
      title: "测试",
      description: "负责验收与验证，用测试和可复现检查确认结果。",
      responsibility: "负责列出并执行验收与验证步骤，记录可复现证据、失败现象与未覆盖边界。",
    },
    researcher: {
      name: "调研",
      title: "调研",
      description: "收集事实、比较可行方案并给出有依据的建议。",
      responsibility: "负责调研现有实现与外部资料，区分已验证事实与假设，给出简洁且有依据的建议。",
    },
    designer: {
      name: "设计",
      title: "设计",
      description: "梳理体验与界面方案，定义清晰的状态、交互与视觉细节。",
      responsibility: "负责梳理用户路径与界面状态，给出可落地的设计约束、交互细节与验收要点。",
    },
    release: {
      name: "发布",
      title: "发布",
      description: "检查发布条件、版本一致性与回滚准备。",
      responsibility: "负责核对发布前检查、版本与元数据一致性、发布步骤和回滚预案，报告阻塞项。",
    },
  },
  presets: {
    standardDev: {
      name: "研发标准队",
      description: "研发、严格只读评审与测试验收的标准组合，适合完整功能交付。",
    },
    fastPair: {
      name: "双人快跑",
      description: "研发 + 严格只读评审的轻量组合，适合小改动和快速迭代。",
    },
  },
} satisfies Messages["team"];
