import { ApiForgeWebContainer } from '../components/ApiForgeWebContainer';
import { handleBackPress } from '../common/OhosHostState';

@Entry
@Component
struct Index {
  onBackPress(): boolean {
    return handleBackPress();
  }

  build() {
    Column() {
      ApiForgeWebContainer()
    }
    .width('100%')
    .height('100%')
  }
}
