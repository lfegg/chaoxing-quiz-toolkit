//! Native dialogs own all filesystem paths. A handle authorizes one sequential
//! transfer only. Never include absolute paths or OS error details in IPC replies.
use std::{
    collections::HashMap,
    fs::{self, File, Metadata},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

use serde::Serialize;
use tauri::{
    ipc::{InvokeBody, Request, Response},
    Manager, WebviewWindow,
};
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons};
use tempfile::NamedTempFile;
use url::Url;
use uuid::Uuid;

const MIB: u64 = 1024 * 1024;
const MAX_CHUNK: u64 = 4 * MIB;
const MAX_TOTAL: u64 = 512 * MIB;
const CHANGED: &str = "选择的文件已变更，请重新导入";
const DENIED: &str = "无权访问桌面操作";

#[derive(Default)]
pub(crate) struct Transfers(Mutex<Session>);

#[derive(Default)]
struct Session {
    readers: HashMap<String, Reader>,
    writer: Option<Writer>,
}

struct Reader {
    file: File,
    size: u64,
    remaining: u64,
    modified: SystemTime,
}

struct Writer {
    file: NamedTempFile,
    target: PathBuf,
    remaining: u64,
    handle: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SelectedEntry {
    source_id: String,
    relative_path: String,
    handle: String,
    size: u64,
}

fn file_error(_: io::Error) -> String {
    "文件操作失败，请检查权限、文件状态和可用空间".into()
}

fn local_path(path: FilePath) -> Result<PathBuf, String> {
    path.into_path().map_err(|_| "请选择本地文件".into())
}

pub(crate) fn authorize(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| DENIED)?;
    let origin = url.origin().ascii_serialization();
    if window.label() != "main"
        || !(origin == "https://tauri.localhost"
            || cfg!(debug_assertions) && origin == "http://127.0.0.1:18781")
    {
        return Err(DENIED.into());
    }
    Ok(())
}

// Native dialogs and disk I/O must stay off the WebView UI thread and async executor.
async fn run<T, F>(window: WebviewWindow, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&WebviewWindow, &mut Session) -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        authorize(&window)?;
        let transfers = window.state::<Transfers>();
        let mut session = transfers
            .inner()
            .0
            .try_lock()
            .map_err(|_| "请先完成当前操作")?;
        let result = task(&window, &mut session);
        if result.is_err() {
            *session = Session::default();
        }
        result
    })
    .await
    .map_err(|_| "桌面操作未完成，请重试")?
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Also skip NTFS junctions and other reparse points.
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

#[derive(Default)]
struct Selection {
    entries: Vec<SelectedEntry>,
    visited: usize,
    total: u64,
    readers: HashMap<String, Reader>,
}

impl Selection {
    fn collect(
        &mut self,
        path: &Path,
        root: &Path,
        source_id: &str,
        mode: &str,
        depth: usize,
    ) -> Result<(), String> {
        self.visited += 1;
        if self.visited > 20_000 || depth > 40 {
            return Err("所选目录项目过多或嵌套过深".into());
        }
        let info = path.symlink_metadata().map_err(file_error)?;
        if is_link(&info) {
            return Ok(());
        }
        let folder = mode == "directory";
        if info.is_dir() && folder {
            for item in fs::read_dir(path).map_err(file_error)? {
                self.collect(
                    &item.map_err(file_error)?.path(),
                    root,
                    source_id,
                    mode,
                    depth + 1,
                )?;
            }
            return Ok(());
        }
        let ext = extension(path);
        let accepted = match ext.as_str() {
            "json" => true,
            "zip" => !folder,
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "avif" | "svg" | "ico" | "tif"
            | "tiff" => folder,
            _ => false,
        };
        if !info.is_file() || !accepted {
            return Ok(());
        }
        let limit = match (mode, ext.as_str()) {
            ("backup", _) => MAX_TOTAL,
            (_, "zip") => 256 * MIB,
            _ => 64 * MIB,
        };
        let size = info.len();
        if size > limit || size > MAX_TOTAL - self.total {
            return Err("文件过大，请分批导入".into());
        }
        self.total += size;
        let relative = if folder {
            path.strip_prefix(root).map_err(|_| CHANGED)?
        } else {
            Path::new(path.file_name().ok_or(CHANGED)?)
        };
        let relative_path = relative
            .to_str()
            .ok_or("无法识别文件名")?
            .replace('\\', "/");
        let handle = Uuid::new_v4().to_string();
        if size > 0 {
            // Keep the original file open until its final chunk. A later rename
            // cannot redirect this token to a different file.
            let mut options = File::options();
            options.read(true);
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                options.share_mode(1).custom_flags(0x0020_0000); // READ, OPEN_REPARSE_POINT
            }
            let file = options.open(path).map_err(file_error)?;
            let current = file.metadata().map_err(file_error)?;
            let modified = info.modified().map_err(file_error)?;
            if !current.is_file()
                || is_link(&current)
                || current.len() != size
                || current.modified().map_err(file_error)? != modified
                || !path.canonicalize().map_err(file_error)?.starts_with(root)
            {
                return Err(CHANGED.into());
            }
            self.readers.insert(
                handle.clone(),
                Reader {
                    file,
                    size,
                    remaining: size,
                    modified,
                },
            );
        }
        self.entries.push(SelectedEntry {
            source_id: source_id.into(),
            relative_path,
            handle,
            size,
        });
        Ok(())
    }

    fn add(&mut self, path: &Path, mode: &str) -> Result<(), String> {
        if is_link(&path.symlink_metadata().map_err(file_error)?) {
            return Ok(());
        }
        let root = path.canonicalize().map_err(file_error)?;
        self.collect(&root, &root, &Uuid::new_v4().to_string(), mode, 0)
    }
}

#[tauri::command]
pub(crate) async fn select_files(
    window: WebviewWindow,
    mode: String,
) -> Result<Vec<SelectedEntry>, String> {
    run(window, move |win, session| {
        *session = Session::default();
        let dialog = win.dialog().file().set_parent(win);
        let paths = match mode.as_str() {
            "directory" => dialog
                .set_title("选择题库文件夹")
                .blocking_pick_folder()
                .map(|path| vec![path]),
            "backup" => dialog
                .set_title("恢复拾题备份")
                .add_filter("备份", &["json", "zip"])
                .blocking_pick_file()
                .map(|path| vec![path]),
            "files" => dialog
                .set_title("导入题库")
                .add_filter("题库", &["json", "zip"])
                .blocking_pick_files(),
            _ => return Err("无效的导入方式".into()),
        };
        let Some(paths) = paths else {
            return Ok(Vec::new());
        };
        let mut selection = Selection::default();
        for path in paths {
            selection.add(&local_path(path)?, &mode)?;
        }
        if selection.entries.is_empty() {
            return Err("未找到可读取的题库文件".into());
        }
        session.readers = selection.readers;
        Ok(selection.entries)
    })
    .await
}

impl Session {
    fn read(&mut self, handle: &str) -> Result<Vec<u8>, String> {
        let reader = self.readers.get_mut(handle).ok_or("请选择文件后重试")?;
        let info = reader.file.metadata().map_err(file_error)?;
        if info.len() != reader.size || info.modified().map_err(file_error)? != reader.modified {
            return Err(CHANGED.into());
        }
        let mut bytes = vec![0; reader.remaining.min(MAX_CHUNK) as usize];
        reader.file.read_exact(&mut bytes).map_err(file_error)?;
        reader.remaining -= bytes.len() as u64;
        if reader.remaining == 0 {
            self.readers.remove(handle);
        }
        Ok(bytes)
    }

    fn write(&mut self, handle: &str, bytes: &[u8]) -> Result<(), String> {
        let mut writer = self.writer.take().ok_or("请先选择保存位置")?;
        if writer.handle != handle
            || bytes.is_empty()
            || bytes.len() as u64 > writer.remaining.min(MAX_CHUNK)
        {
            return Err("备份文件写入中断，请重试".into());
        }
        writer.file.write_all(bytes).map_err(file_error)?;
        writer.remaining -= bytes.len() as u64;
        if writer.remaining > 0 {
            self.writer = Some(writer);
        } else {
            writer.file.as_file().sync_all().map_err(file_error)?;
            writer
                .file
                .persist(writer.target)
                .map_err(|e| file_error(e.error))?;
        }
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn read_chunk(window: WebviewWindow, handle: String) -> Result<Response, String> {
    run(window, move |_, session| {
        session.read(&handle).map(Response::new)
    })
    .await
}

fn backup_extension(name: &str, size: u64) -> Result<String, String> {
    let path = Path::new(name);
    let ext = extension(path);
    if size == 0
        || size > MAX_TOTAL
        || !matches!(ext.as_str(), "zip" | "json")
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || "_.() -".contains(c))
        || !matches!(path.file_stem().and_then(|s| s.to_str()), Some(stem) if (1..=160).contains(&stem.chars().count()))
    {
        return Err("文件名或大小无效".into());
    }
    Ok(ext)
}

impl Writer {
    fn create(target: PathBuf, ext: &str, size: u64) -> Result<Self, String> {
        if extension(&target) != ext {
            return Err(format!("请选择 .{ext} 文件"));
        }
        let file =
            NamedTempFile::new_in(target.parent().ok_or("请选择保存位置")?).map_err(file_error)?;
        Ok(Self {
            file,
            target,
            handle: Uuid::new_v4().to_string(),
            remaining: size,
        })
    }
}

#[tauri::command]
pub(crate) async fn begin_save(
    window: WebviewWindow,
    name: String,
    size: u64,
) -> Result<Option<String>, String> {
    run(window, move |win, session| {
        *session = Session::default();
        let ext = backup_extension(&name, size)?;
        let target = win
            .dialog()
            .file()
            .set_parent(win)
            .set_title("保存拾题文件")
            .set_file_name(name)
            .add_filter("拾题文件", &[&ext])
            .blocking_save_file();
        let Some(path) = target else { return Ok(None) };
        let writer = Writer::create(local_path(path)?, &ext, size)?;
        let handle = writer.handle.clone();
        session.writer = Some(writer);
        Ok(Some(handle))
    })
    .await
}

#[tauri::command]
pub(crate) async fn write_chunk(window: WebviewWindow, request: Request<'_>) -> Result<(), String> {
    let handle = request
        .headers()
        .get("x-shiti-handle")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if bytes.len() as u64 <= MAX_CHUNK => bytes.clone(),
        _ => Vec::new(),
    };
    run(window, move |_, session| session.write(&handle, &bytes)).await
}

#[tauri::command]
pub(crate) async fn cancel_transfer(window: WebviewWindow) -> Result<(), String> {
    run(window, |_, session| {
        *session = Session::default();
        Ok(())
    })
    .await
}

fn external_url(raw: &str) -> Result<Url, String> {
    if raw.len() > 4096 || raw.chars().any(char::is_control) {
        return Err("链接无效".into());
    }
    let url = Url::parse(raw).map_err(|_| "链接无效")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("仅支持 HTTPS 链接".into());
    }
    Ok(url)
}

#[tauri::command]
pub(crate) async fn open_external(window: WebviewWindow, url: String) -> Result<(), String> {
    run(window, move |win, _| {
        let url = external_url(&url)?;
        let confirmed = win
            .dialog()
            .message(format!(
                "在系统浏览器中打开 {}？\n\n{}",
                url.host_str().unwrap_or_default(),
                url
            ))
            .title("打开外部链接")
            .parent(win)
            .buttons(MessageDialogButtons::OkCancel)
            .blocking_show();
        if confirmed {
            open::that(url.as_str()).map_err(|_| "无法打开系统浏览器")?;
        }
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests;
