import { describe, expect, it } from "vitest";
import { detectPreferredLocale, translateRuntimeText, translateText } from "./localization";

describe("localization", () => {
  it("prefers an explicit URL language over stored and browser preferences", () => {
    expect(detectPreferredLocale({
      search: "?lang=en",
      storedLocale: "zh-CN",
      browserLanguages: ["zh-CN"]
    })).toBe("en");

    expect(detectPreferredLocale({
      search: "?lang=zh",
      storedLocale: "en",
      browserLanguages: ["en-US"]
    })).toBe("zh-CN");
  });

  it("uses English for non-Chinese browsers and keeps Chinese for Chinese browsers", () => {
    expect(detectPreferredLocale({ search: "", storedLocale: null, browserLanguages: ["en-US"] })).toBe("en");
    expect(detectPreferredLocale({ search: "", storedLocale: null, browserLanguages: ["zh-CN", "en-US"] })).toBe("zh-CN");
  });

  it("translates the GitHub error and its cause without changing paths", () => {
    const source = "GitHub 公开库读取失败：资料/示例.md 的实际字节数与清单不符，请重新读取公开仓库。";
    expect(translateRuntimeText(source, "zh-CN")).toBe(source);
    expect(translateRuntimeText("hidden or non-regular file", "zh-CN")).toBe("隐藏文件或非常规文件");
    expect(translateRuntimeText("blocked directory: dist", "zh-CN")).toBe("已排除目录：dist");
    expect(translateRuntimeText(source, "en")).toBe("Could not read the public GitHub repository: The size of 资料/示例.md does not match the manifest. Reload the repository.");
    expect(translateRuntimeText("GitHub 返回了不完整的内容（HTTP 206）。", "en")).toBe("GitHub returned a partial response (HTTP 206).");
  });

  it("translates static interface labels and dynamic graph summaries", () => {
    expect(translateText("连接你的知识库", "en")).toBe("Connect your knowledge base");
    expect(translateText("连接你的知识库", "zh-CN")).toBe("连接你的知识库");
    expect(translateText("按知识类型聚类", "en")).toBe("Cluster by knowledge type");
    expect(translateText("删除本机保存的 DeepSeek API key？删除后在线 Agent 将停止工作。", "en"))
      .toBe("Delete the locally stored DeepSeek API key? Online Agent features will stop working.");
    expect(translateRuntimeText("12 个领域 · 36 条跨域依据", "en")).toBe("12 domains · 36 cross-domain evidence links");
    expect(translateRuntimeText("已框选 4 篇文档", "en")).toBe("4 documents selected");
  });
});
