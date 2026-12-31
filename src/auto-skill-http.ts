// 面板管理端 API：自动生成对接 Skill 的状态查询、触发生成与规则层读写。
// 全部在管理员会话门之后调用（src/index.ts 已验 requireAdminUser）。

import {
  autoRegenerateSkills,
  clearSkillRules,
  DEFAULT_SKILL_RULES,
  generateAllSkills,
  generateSkillForScope,
  getAgentAutoSkillStatus,
  getAutoSkillStatus,
  readSkillRules,
  saveSkillRules,
} from "./auto-skill";
import type { Env } from "./env";
import { json, methodNotAllowed, mutationGate, readJsonBody } from "./http";
import { logOp, panelActor } from "./oplog";

const MAX_RULES_BODY_BYTES = 16 * 1024;

export async function handleAutoSkillRequest(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path !== "/api/auto-skill" && !path.startsWith("/api/auto-skill/")) return null;
  const method = request.method.toUpperCase();

  if (path === "/api/auto-skill/status") {
    if (method !== "GET") return methodNotAllowed("GET");
    try {
      const status = await getAutoSkillStatus(env);
      return json({ ok: true, ...status });
    } catch {
      return json({ ok: false, error: "暂时无法读取对接 Skill 状态，请确认已应用迁移" }, 503);
    }
  }

  const agentMatch = /^\/api\/auto-skill\/agent\/([A-Za-z0-9_-]+)$/.exec(path);
  if (agentMatch && agentMatch[1]) {
    if (method !== "GET") return methodNotAllowed("GET");
    try {
      const item = await getAgentAutoSkillStatus(env, agentMatch[1]);
      if (!item) return json({ ok: false, error: "Agent 不存在" }, 404);
      const rules = await readSkillRules(env.DB);
      return json({ ok: true, item, rules: { ...rules, default_content: DEFAULT_SKILL_RULES } });
    } catch {
      return json({ ok: false, error: "暂时无法读取该 Agent 的对接 Skill 状态" }, 503);
    }
  }

  if (path === "/api/auto-skill/generate") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, 4096);
    if (!body.ok) return body.response;
    const scopeRaw = typeof body.value.scope === "string" ? body.value.scope.trim() : "all";
    const scope = scopeRaw || "all";
    const actor = await panelActor(request, env);
    const now = Date.now();
    try {
      if (scope === "all") {
        const generated = await generateAllSkills(env, actor, now);
        await logOp(env.DB, {
          actor,
          module: "Skills",
          action: "生成",
          targetId: "auto-skill-all",
          targetName: "对接 Skill",
          text: `生成了对接 Skill（共 ${generated.length} 份）`,
        });
        const status = await getAutoSkillStatus(env, now);
        return json({
          ok: true,
          generated: generated.map((g) => ({
            scope: g.scope,
            skill_id: g.skill.id,
            skill_name: g.skill.name,
            version: g.skill.version,
            repo_sync: g.repoSync,
          })),
          status,
        });
      }
      const one = await generateSkillForScope(env, scope, actor, now);
      await logOp(env.DB, {
        actor,
        module: "Skills",
        action: "生成",
        targetId: one.skill.id,
        targetName: one.skill.name,
        text: `生成了对接 Skill「${one.skill.name}」`,
      });
      const status = await getAutoSkillStatus(env, now);
      return json({
        ok: true,
        generated: [
          {
            scope,
            skill_id: one.skill.id,
            skill_name: one.skill.name,
            version: one.skill.version,
            repo_sync: one.repoSync,
          },
        ],
        skill: one.skill,
        status,
      });
    } catch (error) {
      const msg = error instanceof Error && error.message ? error.message : "生成对接 Skill 失败";
      return json({ ok: false, error: msg }, msg === "未找到对应的 Agent" ? 404 : 500);
    }
  }

  if (path === "/api/auto-skill/rules") {
    if (method === "GET") {
      try {
        const rules = await readSkillRules(env.DB);
        return json({ ok: true, rules: { ...rules, default_content: DEFAULT_SKILL_RULES } });
      } catch {
        return json({ ok: false, error: "暂时无法读取规则层" }, 503);
      }
    }
    if (method === "PUT") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_RULES_BODY_BYTES);
      if (!body.ok) return body.response;
      if (typeof body.value.content !== "string") {
        return json({ ok: false, error: "规则内容格式不正确" }, 400);
      }
      const actor = await panelActor(request, env);
      const now = Date.now();
      try {
        const rules = await saveSkillRules(env.DB, body.value.content, now);
        const regenerated = await autoRegenerateSkills(env, { actor, reason: "规则层已更新", now });
        await logOp(env.DB, {
          actor,
          module: "Skills",
          action: "修改",
          targetId: "skill-rules",
          targetName: "对接规则层",
          text: regenerated > 0 ? `更新了对接 Skill 规则层并自动重生成 ${regenerated} 份` : "更新了对接 Skill 规则层",
        });
        const status = await getAutoSkillStatus(env, now);
        return json({
          ok: true,
          rules: { ...rules, default_content: DEFAULT_SKILL_RULES },
          regenerated,
          status,
        });
      } catch (error) {
        const msg = error instanceof Error && error.message ? error.message : "规则层保存失败";
        return json({ ok: false, error: msg }, 400);
      }
    }
    if (method === "DELETE") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const actor = await panelActor(request, env);
      const now = Date.now();
      try {
        const rules = await clearSkillRules(env.DB, now);
        const regenerated = await autoRegenerateSkills(env, { actor, reason: "规则层已更新", now });
        await logOp(env.DB, {
          actor,
          module: "Skills",
          action: "删除",
          targetId: "skill-rules",
          targetName: "对接规则层",
          text: "清空了对接 Skill 规则层",
        });
        const status = await getAutoSkillStatus(env, now);
        return json({
          ok: true,
          rules: { ...rules, default_content: DEFAULT_SKILL_RULES },
          regenerated,
          status,
        });
      } catch {
        return json({ ok: false, error: "清空规则层失败" }, 500);
      }
    }
    return methodNotAllowed("GET, PUT, DELETE");
  }

  return null;
}
