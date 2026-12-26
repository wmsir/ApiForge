use super::*;

#[test]
fn parses_adb_devices_and_frida_ps_outputs() {
    let adb_out = "\
List of devices attached
emulator-5554          device product:sdk_gphone64 model:Pixel_8 transport_id:1
R5CW10ABCD             unauthorized usb:1-1
";
    let devs = parse_adb_devices_output(adb_out);
    assert_eq!(devs.len(), 2);
    assert_eq!(devs[0].serial, "emulator-5554");
    assert_eq!(devs[0].state, "device");
    assert_eq!(devs[0].model, "Pixel_8");
    assert_eq!(devs[0].product, "sdk_gphone64");
    assert_eq!(devs[1].state, "unauthorized");

    let frida_out = "\
 PID  Name
----  ----------------
1234  com.example.shop
5678  System UI
";
    let procs = parse_frida_ps_output(frida_out);
    assert_eq!(procs, vec!["1234 com.example.shop", "5678 System UI"]);
}

#[test]
fn validates_inputs_strictly() {
    let bad_action = run_device_qa_action(DeviceQaRequest {
        action: "rm_rf".into(),
        serial: String::new(),
        proxy_host: String::new(),
        proxy_port: 0,
        ca_cert_path: String::new(),
    });
    assert!(bad_action.is_err());

    let bad_serial = run_device_qa_action(DeviceQaRequest {
        action: "clear_proxy".into(),
        serial: "abc;whoami".into(),
        proxy_host: String::new(),
        proxy_port: 0,
        ca_cert_path: String::new(),
    });
    assert!(bad_serial.is_err());

    let bad_host = run_device_qa_action(DeviceQaRequest {
        action: "set_proxy".into(),
        serial: "emulator-5554".into(),
        proxy_host: "127.0.0.1 && calc".into(),
        proxy_port: 8899,
        ca_cert_path: String::new(),
    });
    assert!(bad_host.is_err());

    let bad_port = run_device_qa_action(DeviceQaRequest {
        action: "set_proxy".into(),
        serial: "emulator-5554".into(),
        proxy_host: "192.168.1.5".into(),
        proxy_port: 0,
        ca_cert_path: String::new(),
    });
    assert!(bad_port.is_err());

    let bad_ca = run_device_qa_action(DeviceQaRequest {
        action: "push_ca".into(),
        serial: String::new(),
        proxy_host: String::new(),
        proxy_port: 0,
        ca_cert_path: "../secret.pem".into(),
    });
    assert!(bad_ca.is_err());
}

#[test]
fn serializes_response_in_camel_case() {
    let resp = DeviceQaResponse {
        ok: true,
        action: "devices".into(),
        devices: vec![DeviceQaDevice {
            serial: "dev1".into(),
            state: "device".into(),
            model: "Pixel".into(),
            product: "panther".into(),
        }],
        processes: Vec::new(),
        summary: "ok".into(),
        output: String::new(),
        error: None,
    };
    let json = serde_json::to_string(&resp).expect("json");
    assert!(json.contains("\"serial\":\"dev1\""));
    assert!(json.contains("\"devices\":["));
}
