use super::*;

const SAMPLE_WSDL: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"
                  xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/"
                  xmlns:xsd="http://www.w3.org/2001/XMLSchema"
                  xmlns:tns="http://weather.example.com/soap"
                  name="WeatherService"
                  targetNamespace="http://weather.example.com/soap">
  <wsdl:types>
    <xsd:schema targetNamespace="http://weather.example.com/soap">
      <xsd:element name="GetWeather">
        <xsd:complexType>
          <xsd:sequence>
            <xsd:element name="City" type="xsd:string"/>
            <xsd:element name="Unit" type="xsd:string"/>
          </xsd:sequence>
        </xsd:complexType>
      </xsd:element>
      <xsd:element name="Ping"/>
    </xsd:schema>
  </wsdl:types>
  <wsdl:message name="GetWeatherInput">
    <wsdl:part name="parameters" element="tns:GetWeather"/>
  </wsdl:message>
  <wsdl:portType name="WeatherPortType">
    <wsdl:operation name="GetWeather">
      <wsdl:input message="tns:GetWeatherInput"/>
    </wsdl:operation>
    <wsdl:operation name="Ping"/>
  </wsdl:portType>
  <wsdl:binding name="WeatherBinding" type="tns:WeatherPortType">
    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>
    <wsdl:operation name="GetWeather">
      <soap:operation soapAction="http://weather.example.com/soap/GetWeather"/>
    </wsdl:operation>
    <wsdl:operation name="Ping">
      <soap:operation soapAction="http://weather.example.com/soap/Ping"/>
    </wsdl:operation>
  </wsdl:binding>
  <wsdl:service name="WeatherService">
    <wsdl:port name="WeatherPort" binding="tns:WeatherBinding">
      <soap:address location="https://weather.example.com/ws/v1"/>
    </wsdl:port>
  </wsdl:service>
</wsdl:definitions>"#;

#[test]
fn parses_wsdl_operations_soap_envelopes_and_collection() {
    let res = parse_wsdl_to_collection(SAMPLE_WSDL).expect("wsdl");
    assert!(res.ok);
    assert_eq!(res.service_name, "WeatherService");
    assert_eq!(res.target_namespace, "http://weather.example.com/soap");
    assert_eq!(res.endpoint, "https://weather.example.com/ws/v1");
    assert_eq!(res.operations.len(), 2);
    assert_eq!(res.collection.requests.len(), 2);

    let op0 = &res.operations[0];
    assert_eq!(op0.name, "GetWeather");
    assert_eq!(op0.soap_action, "http://weather.example.com/soap/GetWeather");
    assert_eq!(op0.input_fields, vec!["City", "Unit"]);
    assert!(op0.soap_envelope.contains("<tns:City>{{City}}</tns:City>"));
    assert!(op0.soap_envelope.contains("<tns:Unit>{{Unit}}</tns:Unit>"));

    let req0 = &res.collection.requests[0];
    assert_eq!(req0.method, "POST");
    assert_eq!(req0.url, "https://weather.example.com/ws/v1");
    assert!(req0.headers.iter().any(|h| h.key == "Content-Type" && h.value.contains("text/xml")));
    assert!(req0.headers.iter().any(|h| h.key == "SOAPAction" && h.value.contains("GetWeather")));
    assert!(matches!(req0.body, BodyConfig::Raw { .. }));
}

#[test]
fn rejects_empty_or_non_xml_wsdl() {
    assert!(parse_wsdl_to_collection("   ").is_err());
    assert!(parse_wsdl_to_collection("not xml at all").is_err());
}
