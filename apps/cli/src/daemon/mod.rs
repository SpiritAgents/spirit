#[cfg(test)]
pub(crate) mod client;
#[cfg(not(test))]
mod client;
pub(crate) mod config;
pub(crate) mod entry;
pub(crate) mod params;
pub(crate) mod paths;
mod resolve;
pub use resolve::resolve_server_data_dir;
#[cfg(test)]
pub(crate) mod runtime;
#[cfg(not(test))]
mod runtime;
#[cfg(test)]
pub(crate) mod ws;
#[cfg(not(test))]
mod ws;

pub use client::{DaemonRpcError, RpcFailure, domain_error_code, is_transport_failure};
pub(crate) use resolve::{format_log_tail_suffix, is_process_alive};
pub(crate) use runtime::DaemonRuntime;
