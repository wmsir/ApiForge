pub mod client;
mod client_rpc;
pub mod http_frame;
pub mod security;
pub mod server;
mod server_rpc;
pub mod ssrf;
pub mod tools;
pub mod tools_exec;
pub mod tools_read;
pub mod tools_schema;
pub mod tools_write;

#[cfg(test)]
#[path = "mcp_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "mcp_hardening_tests.rs"]
mod hardening_tests;
