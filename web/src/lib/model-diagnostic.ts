/**
 * 模型配置诊断工具
 *
 * 用于检查模型的思考强度支持情况
 */

import type { PlatformModel } from "@/services/api/platform";

export type ModelDiagnosticResult = {
  modelId: string;
  displayName: string;
  hasReasoningEfforts: boolean;
  reasoningEfforts: string[];
  suggestedFix?: string;
};

/**
 * 诊断模型是否支持思考强度
 */
export function diagnoseModelReasoningSupport(model: PlatformModel): ModelDiagnosticResult {
  const hasReasoningEfforts = Boolean(model.reasoningEfforts?.length);

  return {
    modelId: model.id,
    displayName: model.displayName || model.model || model.id,
    hasReasoningEfforts,
    reasoningEfforts: model.reasoningEfforts || [],
    suggestedFix: !hasReasoningEfforts
      ? "该模型在后端配置中没有 reasoningEfforts 字段，或该数组为空。请检查后端 /api/v1/models 返回的数据。"
      : undefined,
  };
}

/**
 * 批量诊断多个模型
 */
export function diagnoseModels(models: PlatformModel[]): ModelDiagnosticResult[] {
  return models.map(diagnoseModelReasoningSupport);
}

/**
 * 生成诊断报告
 */
export function generateDiagnosticReport(models: PlatformModel[]): string {
  const results = diagnoseModels(models);
  const modelsWithoutEfforts = results.filter(r => !r.hasReasoningEfforts);

  let report = `模型思考强度诊断报告\n`;
  report += `======================\n\n`;
  report += `总模型数: ${results.length}\n`;
  report += `支持思考强度: ${results.length - modelsWithoutEfforts.length}\n`;
  report += `不支持思考强度: ${modelsWithoutEfforts.length}\n\n`;

  if (modelsWithoutEfforts.length > 0) {
    report += `不支持思考强度的模型:\n`;
    report += `-----------------------\n`;
    modelsWithoutEfforts.forEach(model => {
      report += `\n模型ID: ${model.modelId}\n`;
      report += `显示名称: ${model.displayName}\n`;
      report += `问题: 没有配置 reasoningEfforts\n`;
      if (model.suggestedFix) {
        report += `建议: ${model.suggestedFix}\n`;
      }
    });
  }

  report += `\n支持思考强度的模型:\n`;
  report += `-----------------------\n`;
  results.filter(r => r.hasReasoningEfforts).forEach(model => {
    report += `\n模型ID: ${model.modelId}\n`;
    report += `显示名称: ${model.displayName}\n`;
    report += `支持的档位: ${model.reasoningEfforts.join(", ")}\n`;
  });

  return report;
}
