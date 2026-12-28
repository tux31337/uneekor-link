use link_server::assistant::{interpret, interpret_with_shots};
use std::io::{self, BufRead, IsTerminal};

fn main() -> io::Result<()> {
    let mut args = std::env::args().skip(1).peekable();
    let parse = if args.next_if(|arg| arg == "--shots").is_some() {
        interpret_with_shots
    } else {
        interpret
    };
    let print_result =
        |message: &str| println!("{}", serde_json::to_string(&parse(message)).unwrap());
    let args: Vec<_> = args.collect();
    if !args.is_empty() {
        print_result(&args.join(" "));
        return Ok(());
    }

    let stdin = io::stdin();
    let interactive = stdin.is_terminal();
    if interactive {
        eprintln!("리포트 요청을 한 줄씩 입력하세요. 빈 줄을 입력하면 종료합니다.");
    }
    for line in stdin.lock().lines() {
        let line = line?;
        if interactive && line.trim().is_empty() {
            break;
        }
        print_result(&line);
    }
    Ok(())
}
