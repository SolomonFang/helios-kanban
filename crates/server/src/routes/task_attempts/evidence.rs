//! Read-only execution evidence for one workspace session.
//!
//! This is the manager-facing completion contract: a diff, the files it touches
//! and the execution processes that produced them, all read from Helios state.
//! The endpoint never mutates anything, never starts an executor and never
//! accepts agent-authored evidence.
//!
//! `validations_verified` is deliberately always `false` here: Helios records
//! process-level exit codes but not one exit code per shell command, so it
//! cannot yet assert that declared validation commands actually ran and passed.
//! Callers must treat unverified validations as a pending human decision rather
//! than as passing evidence.

use axum::{
    Extension,
    extract::{Query, State},
    response::Json as ResponseJson,
};
use db::models::{
    execution_process::{ExecutionProcess, ExecutionProcessRunReason, ExecutionProcessStatus},
    session::Session,
    workspace::Workspace,
};
use deployment::Deployment;
use git::GitService;
use serde::{Deserialize, Serialize};
use services::services::diff_stream::collect_workspace_diffs;
use utils::{
    diff::{Diff, DiffChangeKind, create_unified_diff_hunks},
    response::ApiResponse,
};
use uuid::Uuid;

use crate::{DeploymentImpl, error::ApiError};

#[derive(Debug, Deserialize)]
pub struct EvidenceQuery {
    /// Session to collect evidence for. Defaults to the workspace's latest session.
    pub session_id: Option<Uuid>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceExecutionProcess {
    pub execution_process_id: String,
    pub session_id: String,
    pub run_reason: ExecutionProcessRunReason,
    pub status: ExecutionProcessStatus,
    pub exit_code: Option<i64>,
    pub started_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEvidence {
    /// Fixed marker so callers can reject evidence not produced by Helios.
    pub source: String,
    pub task_id: Option<String>,
    pub workspace_id: String,
    pub session_id: Option<String>,
    pub collected_at: String,
    pub diff: String,
    pub changed_files: Vec<String>,
    pub execution_processes: Vec<EvidenceExecutionProcess>,
    /// Always false until Helios executes the declared validations itself.
    pub validations_verified: bool,
    pub validations_note: String,
}

fn diff_path(diff: &Diff) -> String {
    GitService::diff_path(diff)
}

/// Renders one file diff as a git-style unified diff, including the
/// `diff --git` header that callers parse to cross-check `changedFiles`.
/// Omitted content is reported as a marker with its recorded stats instead of
/// pretending the file is unchanged.
fn render_diff(diff: &Diff) -> String {
    let path = diff_path(diff);
    let header = format!("diff --git a/{path} b/{path}\n");
    if diff.content_omitted {
        return format!(
            "{header}# Helios omitted this file's content ({} additions, {} deletions)\n",
            diff.additions.unwrap_or(0),
            diff.deletions.unwrap_or(0)
        );
    }
    let old = diff.old_content.as_deref().unwrap_or_default();
    let new = diff.new_content.as_deref().unwrap_or_default();
    let added = matches!(diff.change, DiffChangeKind::Added);
    let deleted = matches!(diff.change, DiffChangeKind::Deleted);
    let hunks = normalize_empty_side(create_unified_diff_hunks(old, new).concat(), added, deleted);
    let body = match diff.change {
        DiffChangeKind::Added => {
            format!("new file mode 100644\n--- /dev/null\n+++ b/{path}\n{hunks}")
        }
        DiffChangeKind::Deleted => {
            format!("deleted file mode 100644\n--- a/{path}\n+++ /dev/null\n{hunks}")
        }
        _ => format!("--- a/{path}\n+++ b/{path}\n{hunks}"),
    };
    format!("{header}{body}")
}

/// An added file has no old side and a deleted file has no new side, but the
/// hunk generator treats an empty string as one blank line. Restore the
/// `-0,0` / `+0,0` ranges git itself produces and drop that synthetic line.
fn normalize_empty_side(hunks: String, empty_old: bool, empty_new: bool) -> String {
    let Some(line_end) = hunks.find('\n') else {
        return hunks;
    };
    let (head, tail) = hunks.split_at(line_end);
    if !head.starts_with("@@") {
        return hunks;
    }
    let mut head = head.to_string();
    let mut tail = tail.to_string();
    if empty_old {
        head = head.replacen("-1 ", "-0,0 ", 1);
        tail = tail.replacen("\n-\n", "\n", 1);
    }
    if empty_new {
        head = head.replacen("+1 ", "+0,0 ", 1);
        tail = tail.replacen("\n+\n", "\n", 1);
    }
    format!("{head}{tail}")
}

#[axum::debug_handler]
pub async fn get_workspace_evidence(
    Extension(workspace): Extension<Workspace>,
    State(deployment): State<DeploymentImpl>,
    Query(query): Query<EvidenceQuery>,
) -> Result<ResponseJson<ApiResponse<WorkspaceEvidence>>, ApiError> {
    let pool = &deployment.db().pool;

    let session = match query.session_id {
        Some(session_id) => Session::find_by_id(pool, session_id).await?,
        None => Session::find_latest_by_workspace_id(pool, workspace.id).await?,
    };
    if let Some(session) = &session
        && session.workspace_id != workspace.id
    {
        return Err(ApiError::BadRequest(
            "Session does not belong to this workspace".to_string(),
        ));
    }

    let task = workspace.parent_task(pool).await?;

    let mut diffs = collect_workspace_diffs(pool, deployment.git(), &workspace)
        .await
        .unwrap_or_default();
    diffs.sort_by_key(diff_path);

    let changed_files: Vec<String> = diffs.iter().map(diff_path).collect();
    let diff = diffs.iter().map(render_diff).collect::<Vec<_>>().join("");

    let processes = match &session {
        Some(session) => ExecutionProcess::find_by_session_id(pool, session.id, false).await?,
        None => Vec::new(),
    };
    let mut execution_processes: Vec<EvidenceExecutionProcess> = processes
        .into_iter()
        .map(|process| EvidenceExecutionProcess {
            execution_process_id: process.id.to_string(),
            session_id: process.session_id.to_string(),
            run_reason: process.run_reason,
            status: process.status,
            exit_code: process.exit_code,
            started_at: process.started_at.to_rfc3339(),
            completed_at: process.completed_at.map(|value| value.to_rfc3339()),
        })
        .collect();
    execution_processes.sort_by(|a, b| a.started_at.cmp(&b.started_at));

    Ok(ResponseJson(ApiResponse::success(WorkspaceEvidence {
        source: "helios-server".to_string(),
        task_id: task.map(|task| task.id.to_string()),
        workspace_id: workspace.id.to_string(),
        session_id: session.map(|session| session.id.to_string()),
        collected_at: chrono::Utc::now().to_rfc3339(),
        diff,
        changed_files,
        execution_processes,
        validations_verified: false,
        validations_note: "Helios records one exit code per execution process, not per shell command. \
            Declared validation commands are therefore unverified until Helios runs them itself."
            .to_string(),
    })))
}
