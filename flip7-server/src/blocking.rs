//! Work that must not hold up the runtime.

/// Do something that waits for the disk or another thread, or that thinks for a
/// while. Before it starts, everything else this worker looks after moves to
/// another thread.
///
/// With a single worker this is not about speed. The accounts client writes to
/// the same database, in transactions that wait between statements. Were a save
/// to keep the worker while it waits for one of those, neither would ever finish.
///
/// It runs in place rather than on a thread for the database, so that a move and
/// its announcement cannot be separated: nobody can cancel the task in between,
/// and the room stays locked. Panics on a current-thread runtime, which has
/// nowhere to move the other tasks to.
pub fn run<T>(work: impl FnOnce() -> T) -> T {
    tokio::task::block_in_place(work)
}
